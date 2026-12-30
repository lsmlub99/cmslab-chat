import "server-only";

import { randomUUID } from "node:crypto";
import { database } from "@/lib/database";
import {
  documentTitle,
  incrementReuse,
  isStrongMatch,
  searchDocuments,
  searchWithExpansion,
  type SearchRow,
} from "@/lib/existing-db";
import { chatModel } from "@/lib/openai";
import { buildSearchQuery, isEmptyAnswer, saysInsufficient, streamAnswer, type HistoryTurn } from "@/lib/rag/answer";
import { resolveQuestion } from "@/lib/rag/conversation-context";
import { GREETING_REPLY, isGreeting, NUMBERED_CLARIFICATION, resolveNumberedFollowup } from "@/lib/rag/numbered-followup";
import { errorCodeOf } from "@/lib/rag/ai-error";
import { selectReferencedItems, selectUsedCitations, stripCitationReferences } from "@/lib/rag/citations";
import { MATCH_COUNT, TOP_MATCH_THRESHOLD } from "@/lib/rag/config";
import { extractUrls } from "@/lib/rag/links";
import { BLOCKED_MESSAGE, checkQuestion } from "@/lib/rag/moderation";
import { sanitizeAnswer } from "@/lib/rag/sanitize";
import { logAiCall, logUserAction } from "@/lib/server/telemetry.server";
import { answerHrCalculator } from "@/lib/hr-calculators";
import { answerOrgDirectoryQuestion } from "@/lib/org-directory";
import { answerCompanySupportQuestion } from "@/lib/company-support";
import { buildKnowledgeGapAnswer, GENERIC_FALLBACK_ANSWER } from "@/lib/team-routing";
import type { Citation } from "@/lib/types";

export const FALLBACK_ANSWER =
  GENERIC_FALLBACK_ANSWER;

export type KnowledgeAnswerStatus = "answered" | "insufficient" | "blocked";
export type KnowledgeInteractionSource = "slack_mcp" | "slack_mention" | "slack_dm";

export type KnowledgeAnswerResult = {
  status: KnowledgeAnswerStatus;
  answer: string;
  citations: Citation[];
  links: { url: string; title: string }[];
  questionId: number;
  conversationId: string;
  responseMs: number;
};

type AnswerActor = {
  id: string;
  email?: string | null;
  name?: string | null;
};

/** 웹과 MCP가 같은 지식 검색·답변·로그 규칙을 사용하도록 만든 완결형 서비스입니다. */
export async function answerKnowledgeQuestion(input: {
  question: string;
  actor: AnswerActor;
  interactionSource: KnowledgeInteractionSource;
  conversationId?: string;
  history?: HistoryTurn[];
}): Promise<KnowledgeAnswerResult> {
  const started = Date.now();
  const conversationId = input.conversationId ?? randomUUID();
  const turns = input.history ?? [];
  const history = turns.filter(turn => !turn.isFallback);
  const common = {
    question: input.question,
    actor: input.actor,
    conversationId,
    interactionSource: input.interactionSource,
    followup: history.length > 0,
  } as const;

  const moderation = await checkQuestion(input.question);
  if (moderation.blocked) {
    const questionId = await insertChatLog({
      ...common,
      answer: BLOCKED_MESSAGE,
      category: "blocked",
      fallback: false,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity: null,
    });
    await recordAction(input.interactionSource, false, started);
    return result("blocked", BLOCKED_MESSAGE, [], [], questionId, conversationId, started);
  }

  const directSlack = input.interactionSource !== "slack_mcp";
  const greeting = isGreeting(input.question);
  const numbered = directSlack ? resolveNumberedFollowup(input.question, turns) : null;
  const resolved = resolveQuestion(input.question, history);
  const question = numbered?.question ?? resolved.question;
  const selectedRows = numbered?.citations ? await loadNumberedSources(numbered.citations) : null;
  const calculator = greeting || numbered ? null : answerHrCalculator(question, history);
  if (calculator) {
    const questionId = await insertChatLog({
      ...common,
      answer: calculator.answer,
      category: calculator.category,
      fallback: false,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity: null,
    });
    await recordCalculatorAction(input.interactionSource, calculator.kind, started);
    return result(
      "answered",
      calculator.answer,
      [],
      calculator.links,
      questionId,
      conversationId,
      started,
    );
  }

  const orgDirectory = greeting || numbered ? null : await answerOrgDirectoryQuestion(question, history);
  if (orgDirectory) {
    const questionId = await insertChatLog({
      ...common,
      answer: orgDirectory.answer,
      category: orgDirectory.category,
      fallback: false,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity: null,
    });
    await recordOrgDirectoryAction(input.interactionSource, started);
    return result("answered", orgDirectory.answer, [], [], questionId, conversationId, started);
  }

  const clarification = greeting ? GREETING_REPLY
    : numbered ? numbered.clarification ?? (selectedRows?.length ? null : NUMBERED_CLARIFICATION)
    : resolved.clarification;
  if (clarification) {
    const questionId = await insertChatLog({
      ...common,
      answer: clarification,
      category: "clarification",
      fallback: false,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity: null,
    });
    await recordAction(input.interactionSource, false, started);
    return result("insufficient", clarification, [], [], questionId, conversationId, started);
  }

  const companySupport = numbered ? null : answerCompanySupportQuestion(question);
  if (companySupport) {
    const questionId = await insertChatLog({
      ...common,
      answer: companySupport.answer,
      category: companySupport.category,
      fallback: false,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity: null,
    });
    await recordCompanySupportAction(input.interactionSource, started);
    return result(
      "answered",
      companySupport.answer,
      [],
      companySupport.links,
      questionId,
      conversationId,
      started,
    );
  }

  const rows = selectedRows ?? await findKnowledge(question, history);
  const topSimilarity = rows.length ? rows[0].similarity : null;
  const tooWeak = !selectedRows && !rows.some(row => isStrongMatch(row, TOP_MATCH_THRESHOLD));

  if (tooWeak) {
    const fallbackAnswer = await buildKnowledgeGapAnswer(question);
    const questionId = await insertChatLog({
      ...common,
      answer: fallbackAnswer,
      category: "fallback",
      fallback: true,
      responseMs: Date.now() - started,
      citationCount: 0,
      topSimilarity,
    });
    await recordAction(input.interactionSource, false, started);
    return result("insufficient", fallbackAnswer, [], [], questionId, conversationId, started);
  }

  const citations = toCitations(rows);
  const aiStarted = Date.now();
  let rawAnswer = "";
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  try {
    const stream = await streamAnswer(question, citations, rows, numbered ? [] : history);
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") rawAnswer += event.delta;
      if (event.type === "response.completed") {
        inputTokens = event.response.usage?.input_tokens;
        outputTokens = event.response.usage?.output_tokens;
      }
      if (event.type === "response.failed" || event.type === "response.incomplete") {
        throw new Error("모델이 답변을 완료하지 못했습니다.");
      }
    }
    await logAiCall({
      provider: "openai",
      model: chatModel(),
      success: true,
      latencyMs: Date.now() - aiStarted,
      inputTokens,
      outputTokens,
    }).catch(() => undefined);
  } catch (error) {
    await logAiCall({
      provider: "openai",
      model: chatModel(),
      success: false,
      latencyMs: Date.now() - aiStarted,
      inputTokens,
      outputTokens,
      errorCode: errorCodeOf(error),
    }).catch(() => undefined);
    throw error;
  }

  const answer = sanitizeAnswer(rawAnswer).trim();
  if (isEmptyAnswer(answer)) throw new Error("답변을 생성하지 못했습니다. 다시 한번 질문해 주세요.");

  const insufficient = saysInsufficient(answer);
  const finalAnswer = insufficient
    ? numbered ? NUMBERED_CLARIFICATION : await buildKnowledgeGapAnswer(question)
    : stripCitationReferences(answer);
  const finalCitations = insufficient ? [] : selectUsedCitations(answer, citations);
  const finalLinks = insufficient ? [] : collectLinks(selectReferencedItems(answer, rows));
  const questionId = await insertChatLog({
    ...common,
    answer: finalAnswer,
    category: insufficient ? (numbered ? "clarification" : "fallback") : String(rows[0].metadata.category || "general"),
    fallback: insufficient && !numbered,
    responseMs: Date.now() - started,
    citationCount: finalCitations.length,
    topSimilarity,
  });

  if (finalCitations.length) {
    await insertCitations(questionId, finalCitations);
    await incrementReuse([...new Set(finalCitations.map(citation => citation.id))]);
  }
  await recordAction(input.interactionSource, !insufficient, started);

  return result(
    insufficient ? "insufficient" : "answered",
    finalAnswer,
    finalCitations,
    finalLinks,
    questionId,
    conversationId,
    started,
  );
}

async function loadNumberedSources(citations: Citation[]): Promise<SearchRow[]> {
  const ids = citations.map(citation => citation.id);
  if (!ids.length) return [];
  const rows = await database()`
    select id, content, metadata from public.documents
    where id = any(${ids}::bigint[]) and nullif(btrim(content), '') is not null
  `;
  const byId = new Map(rows.map(row => [Number(row.id), row]));
  if (ids.some(id => !byId.has(id))) return [];
  return citations.map(citation => {
    const row = byId.get(citation.id)!;
    return {
      id: citation.id,
      content: String(row.content),
      metadata: row.metadata ?? {},
      similarity: citation.similarity ?? 0,
      matchedLexically: false,
      keywordHits: 0,
    };
  });
}

async function findKnowledge(question: string, history: HistoryTurn[]) {
  const searchQuery = buildSearchQuery(question, history);
  let rows = await searchDocuments(searchQuery, MATCH_COUNT);
  if (!rows.some(row => isStrongMatch(row, TOP_MATCH_THRESHOLD))) {
    const retried = await searchWithExpansion(searchQuery, MATCH_COUNT);
    if (retried.some(row => isStrongMatch(row, TOP_MATCH_THRESHOLD))) rows = retried;
  }
  return rows;
}

type ChatLogInput = {
  question: string;
  answer: string;
  category: string;
  fallback: boolean;
  actor: AnswerActor;
  conversationId: string;
  interactionSource: KnowledgeInteractionSource;
  responseMs: number;
  followup: boolean;
  citationCount: number;
  topSimilarity: number | null;
};

async function insertChatLog(input: ChatLogInput) {
  const rows = await database()`
    insert into public.chat_logs
      (user_message, bot_answer, category, is_fallback, user_id, user_email, user_name,
       conversation_id, response_ms, is_followup, citation_count, top_similarity, interaction_source)
    values
      (${input.question}, ${input.answer}, ${input.category}, ${input.fallback}, ${input.actor.id},
       ${input.actor.email ?? null}, ${input.actor.name ?? null}, ${input.conversationId}, ${input.responseMs},
       ${input.followup}, ${input.citationCount}, ${input.topSimilarity}, ${input.interactionSource})
    returning id
  `;
  return Number(rows[0].id);
}

async function insertCitations(chatLogId: number, citations: Citation[]) {
  if (!citations.length) return;
  const sql = database();
  await sql`
    insert into public.chat_log_citations ${sql(
      citations.map((citation, index) => ({
        chat_log_id: chatLogId,
        document_id: citation.id,
        position: index,
        title: citation.title,
        source_url: citation.sourceUrl ?? null,
        similarity: citation.similarity ?? null,
      })),
      "chat_log_id", "document_id", "position", "title", "source_url", "similarity",
    )}
  `;
}

function toCitations(rows: SearchRow[]): Citation[] {
  return rows.map(row => ({
    id: row.id,
    title: documentTitle(row.metadata),
    sourceUrl: row.metadata.source_url
      ? String(row.metadata.source_url)
      : extractUrls(row.content)[0],
    page: row.metadata.page ? Number(row.metadata.page) : undefined,
    similarity: Number(row.similarity.toFixed(4)),
  }));
}

function collectLinks(rows: SearchRow[]) {
  const seen = new Map<string, { url: string; title: string }>();
  for (const row of rows) {
    const title = documentTitle(row.metadata);
    for (const url of extractUrls(row.content)) {
      if (!seen.has(url)) seen.set(url, { url, title });
    }
    if (seen.size >= 5) break;
  }
  return [...seen.values()].slice(0, 5);
}

function result(
  status: KnowledgeAnswerStatus,
  answer: string,
  citations: Citation[],
  links: { url: string; title: string }[],
  questionId: number,
  conversationId: string,
  started: number,
): KnowledgeAnswerResult {
  return { status, answer, citations, links, questionId, conversationId, responseMs: Date.now() - started };
}

async function recordAction(source: KnowledgeInteractionSource, success: boolean, started: number) {
  await logUserAction({
    action: source === "slack_mcp"
      ? "mcp_ask_company_knowledge"
      : source === "slack_dm"
        ? "slack_dm_ask_company_knowledge"
        : "slack_mention_ask_company_knowledge",
    success,
    latencyMs: Date.now() - started,
  }).catch(() => undefined);
}

async function recordCalculatorAction(
  source: KnowledgeInteractionSource,
  kind: "annual_leave" | "severance",
  started: number,
) {
  const prefix = source === "slack_mcp"
    ? "mcp"
    : source === "slack_dm"
      ? "slack_dm"
      : "slack_mention";
  await logUserAction({
    action: `${prefix}_calculate_${kind}`,
    success: true,
    latencyMs: Date.now() - started,
  }).catch(() => undefined);
}

async function recordOrgDirectoryAction(source: KnowledgeInteractionSource, started: number) {
  const prefix = source === "slack_mcp"
    ? "mcp"
    : source === "slack_dm"
      ? "slack_dm"
      : "slack_mention";
  await logUserAction({
    action: `${prefix}_query_org_directory`,
    success: true,
    latencyMs: Date.now() - started,
  }).catch(() => undefined);
}

async function recordCompanySupportAction(source: KnowledgeInteractionSource, started: number) {
  const prefix = source === "slack_mcp"
    ? "mcp"
    : source === "slack_dm"
      ? "slack_dm"
      : "slack_mention";
  await logUserAction({
    action: `${prefix}_answer_company_support_faq`,
    success: true,
    latencyMs: Date.now() - started,
  }).catch(() => undefined);
}
