import type { Citation } from "@/lib/types";
import { chatModel, openai } from "@/lib/openai";
import { CONTEXT_CHAR_BUDGET, INSUFFICIENT_MARKER } from "@/lib/rag/config";
import { relevantHistory, type HistoryTurn } from "@/lib/rag/conversation-context";
import { redactSensitiveText } from "@/lib/rag/redact";

export { buildSearchQuery, HISTORY_TURNS, type HistoryTurn } from "@/lib/rag/conversation-context";

export function answerInstructions() {
  return `당신은 팀 내부 지식베이스 챗봇입니다.

규칙
- 제공된 KNOWLEDGE CONTEXT 안의 정보만 사용하세요. 일반 상식이나 외부 지식으로 보충하지 마세요.
- 근거에 없는 사내 규정, 금액, 일수, 일정, 담당자, URL을 만들어 내지 마세요.
- 답변의 모든 문장은 근거 문서에 실제로 적혀 있어야 합니다. 회사에서 흔히 그렇게 한다는 이유로,
  또는 일반적으로 알려진 절차라는 이유로 문장을 지어내지 마세요.
- 문서에 구체적인 값 대신 공식 확인 방법이나 문의처가 적혀 있으면, 그 방법을 답변으로 안내하세요.
- 질문과 직접 관련된 내용이나 확인 방법을 모두 찾을 수 없을 때만 "${INSUFFICIENT_MARKER}" 라고 답하세요.
- 한국어로, 질문에 대한 결론을 먼저 답하세요. 위치·비용·시간 등 실행에 필요한 조건이 근거에 있으면 함께 알려 주세요. 간단한 질문은 짧게 답하고, 절차는 "1." "2." 처럼 번호로 쓰세요.
- 마크다운 서식을 쓰지 마세요. **굵게**, __밑줄__, \`코드\`, # 제목, 표 기호를 출력하지 마세요. 순수한 문장으로만 쓰세요.
- 따옴표는 곧은 따옴표(")만 쓰고, 굳이 필요하지 않으면 따옴표를 쓰지 마세요.
- URL을 답변에 적지 마세요. 관련 링크가 실제로 있으면 시스템이 답변 아래에 별도로 표시합니다.
  링크가 있다고 추측하거나 "아래 링크에서 확인하세요"라고 안내하지 마세요.
- 문서끼리 내용이 충돌하면 두 내용을 함께 알리고 관리자 확인이 필요하다고 쓰세요.
- 일상적인 가족 호칭과 상황 표현은 근거 문서의 정확한 대상에 대응하세요. 예를 들어 조부모 사망과
  자녀 결혼은 서로 다른 경조 기준이므로, 관계와 사건을 바꾸거나 넓혀 해석하지 마세요.
- 누구의 가족인지에 따라 기준이 달라지는데 질문에서 관계를 확인할 수 없다면 임의로 가정하지 말고
  필요한 관계를 짧게 되물으세요.
- 문서를 근거로 안내했다면 마지막 줄에 실제로 사용한 출처를 [출처 1], [출처 3] 형식으로 표시하세요.
- 인사나 추가 정보를 묻는 말만 했다면 출처 표시를 쓰지 마세요.`;
}

export function contextFor(citations: Citation[], chunks: { content: string; metadata?: Record<string, unknown> }[]) {
  const parts: string[] = [];
  let used = 0;

  for (const [index, citation] of citations.entries()) {
    const content = redactSensitiveText(chunks[index]?.content ?? "");
    if (!content) continue;

    const remaining = CONTEXT_CHAR_BUDGET - used;
    if (remaining <= 200) break;

    const body = content.length > remaining ? `${content.slice(0, remaining)}…` : content;
    const metadata = chunks[index]?.metadata ?? {};
    const label = [citation.title, citation.page ? `${citation.page}쪽` : ""].filter(Boolean).join(" · ");
    const governance = [
      metadata.authority === "official" ? "공식 문서" : metadata.authority === "draft" ? "초안" : "참고 문서",
      metadata.owner ? `담당: ${String(metadata.owner)}` : "",
      metadata.effective_date ? `시행일: ${String(metadata.effective_date)}` : "",
      metadata.expires_at ? `만료일: ${String(metadata.expires_at)}` : "",
    ].filter(Boolean).join(" · ");
    parts.push(`[출처 ${index + 1}] ${label}${governance ? `\n문서 정보: ${governance}` : ""}${citation.sourceUrl ? `\nURL: ${citation.sourceUrl}` : ""}\n${body}`);
    used += body.length;
  }

  return parts.join("\n\n---\n\n");
}

export async function streamAnswer(
  question: string,
  citations: Citation[],
  chunks: { content: string }[],
  history: HistoryTurn[] = [],
) {
  const client = openai();

  const messages = relevantHistory(question, history).flatMap(turn => [
    { role: "user" as const, content: turn.question },
    { role: "assistant" as const, content: turn.answer },
  ]);

  return client.responses.create({
    model: chatModel(),
    instructions: answerInstructions(),
    input: [
      ...messages,
      {
        role: "user" as const,
        content: `KNOWLEDGE CONTEXT\n${contextFor(citations, chunks)}\n\nUSER QUESTION\n${question}`,
      },
    ],
    max_output_tokens: 600,
    stream: true,
  });
}

/**
 * 모델이 "근거가 부족합니다"라고 답했는지 — 즉 진짜 지식 공백인지 판정합니다.
 * 이때만 미답변 대기열에 넣어야 관리자가 채울 문서를 알 수 있습니다.
 */
export function saysInsufficient(answer: string) {
  const trimmed = answer.trim();
  if (!trimmed) return false;
  return trimmed.length <= INSUFFICIENT_MARKER.length + 12 && trimmed.includes(INSUFFICIENT_MARKER);
}

/**
 * 모델이 아무것도 내놓지 않은 경우.
 *
 * 지식 공백과는 다릅니다. 실제로 근거를 6개나 찾아 유사도 0.46이 나온 질문에서
 * 모델이 빈 응답을 돌려준 적이 있는데, 이걸 "지식 없음"으로 기록하는 바람에
 * 답변 가능한 질문이 미답변 대기열에 쌓였습니다.
 * 이건 일시적인 오류이므로 기록하지 않고 사용자에게 재시도를 안내합니다.
 */
export function isEmptyAnswer(answer: string) {
  return answer.trim().length === 0;
}
