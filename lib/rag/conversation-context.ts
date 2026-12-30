import { normalizeQuestion } from "./question-normalization";
import type { Citation } from "../types";

export type HistoryTurn = {
  question: string;
  answer: string;
  createdAt?: string;
  clarification?: boolean;
  isFallback?: boolean;
  citations?: Array<Citation & { position?: number }>;
};

/**
 * 전체 대화는 DB에 남기되, 매 요청에는 최근 대화만 전달해 토큰 사용량과 응답 지연을 제한합니다.
 */
export const HISTORY_TURNS = 6;
const FOLLOW_UP_WINDOW_MS = 30 * 60 * 1000;

const REGISTRATION = /^(?:(?:그럼|그러면|근데|그리고|그거|그건|이거|이건|혹시)\s+)*등록(?:은|을|이|도|하려면|하려고|하는)?(?:\s|$)/u;
const REGISTRATION_TOPIC = /등록|사전\s*등록|차량번호|번호판|모바일카드|차량|방문객|빌딩매니저|회원\s*가입/u;
const CLARIFY_REGISTRATION = "어떤 등록을 말하시는 건가요? 방문 차량 등록, 모바일 출입 앱 등록, 그 외 다른 등록인지 알려 주세요.";
const CLARIFY_TOPIC = "어떤 사내 업무나 제도를 말씀하시는 건가요? 대상이나 상황을 한 가지 알려 주시면 찾아볼게요.";
const REGISTRATION_CHOICES: Record<string, string> = {
  주차: "방문 차량 주차 등록은 어떻게 하나요?",
  방문차량: "방문 차량 주차 등록은 어떻게 하나요?",
  방문객: "방문객 등록은 어떻게 하나요?",
  출입앱: "에스원 모바일 출입 앱 등록은 어떻게 하나요?",
  모바일카드: "에스원 모바일 출입 앱 등록은 어떻게 하나요?",
};

// 조사와 어미를 뺀 뒤에도 구체적인 단어가 남으면 새 주제로 검색합니다.
const FOLLOW_UP_WORDS = new Set([
  "그럼", "그러면", "그래서", "근데", "그리고", "또", "더", "혹시", "추가", "다른", "다시", "그냥",
  "그거", "그걸", "그건", "그게", "그것", "그쪽", "그때", "그중", "이거", "이건", "이게", "이것",
  "저거", "저건", "거기", "여기", "방금", "아까", "위에", "해당", "나", "저",
  "평일", "주말", "야간", "오늘", "내일", "몇", "몇명", "몇시", "얼마나", "뭐", "뭘", "무슨", "어떤",
  "어떻게", "어케", "왜", "누구", "언제", "어디", "얼마", "며칠", "명이야", "시야",
  "비용", "시간", "가격", "신청", "등록", "예약", "방법", "절차", "가능", "필요", "걸려", "들어",
  "하면", "할까", "할", "수", "있어", "있나", "없어", "해", "해줘", "해주세요", "해야",
  "되나", "돼", "안", "안돼", "알려줘", "알려주세요", "받아", "쓰면", "적어", "넣어", "가면", "내야", "써",
  "함", "하지", "하는", "해야지", "하면돼", "가능함", "알려주라", "부탁", "좀", "말고", "다른거", "ㅈㅂ", "제발",
]);
const FOLLOW_UP_SUFFIX = /(?:에서|한테|에게|하려면|해도|하나요|한가요|하면|인가요|이에요|예요|이야|부터|까지|라고|서|야|은|는|이|가|을|를|도|에|의|로|요)$/u;
const FLOOR = /^\d+층(?:도|은|는|에)?$/u;
const LEAVE_DURATION = /^휴가는?\s+(?:며칠|몇\s*일)(?:이야|이에요|인가요)?$/u;
const LEAVE_TOPIC = /휴가|휴직|연차|월차|경조|결혼|돌아가|장례|출산/u;

function dependsOnHistory(question: string, previousQuestion: string) {
  const words = normalizeQuestion(question).normalize("NFKC").replace(/[^\p{L}\p{N}\s]/gu, " ").trim();
  return Boolean(words) && ((LEAVE_DURATION.test(words) && LEAVE_TOPIC.test(previousQuestion)) || words.split(/\s+/).every(word => (
    FOLLOW_UP_WORDS.has(word) || FOLLOW_UP_WORDS.has(word.replace(FOLLOW_UP_SUFFIX, "")) || FLOOR.test(word)
  )));
}

function isRecent(turn: HistoryTurn) {
  return !turn.createdAt || Date.now() - Date.parse(turn.createdAt) <= FOLLOW_UP_WINDOW_MS;
}

export function resolveQuestion(question: string, history: HistoryTurn[]) {
  const normalized = normalizeQuestion(question);
  const previous = history.at(-1);
  if (previous?.clarification && isRecent(previous) && previous.answer === CLARIFY_REGISTRATION) {
    const choice = normalized.replace(/[\s.!?]+/gu, "").replace(/(?:이요|요)$/u, "");
    if (Object.hasOwn(REGISTRATION_CHOICES, choice)) {
      return { question: REGISTRATION_CHOICES[choice], clarification: null };
    }
  }

  const normalizedWords = normalized.trim();
  const onlyNoise = !/[\p{Script=Latin}\p{N}가-힣]/u.test(normalizedWords) ||
    /^(?:[ㄱ-ㅎㅏ-ㅣ]+(?:\s+|$))+$/u.test(normalizedWords);
  if (onlyNoise) return { question: normalized, clarification: CLARIFY_TOPIC };
  if (!dependsOnHistory(normalized, "")) return { question: normalized, clarification: null };
  const context = relevantHistory(normalized, history);
  const registration = REGISTRATION.test(normalized.trim());
  const hasTopic = context.some((turn, index) =>
    !dependsOnHistory(turn.question, context[index - 1]?.question ?? "") &&
    (!registration || REGISTRATION_TOPIC.test(`${turn.question} ${turn.answer}`)),
  );
  const clarification = hasTopic ? null : registration ? CLARIFY_REGISTRATION : CLARIFY_TOPIC;
  return { question: normalized, clarification };
}

/**
 * 후속 질문에는 최근 주제와 그 주제에 딸린 후속 질문만 가져옵니다.
 */
export function relevantHistory(question: string, history: HistoryTurn[]) {
  const recent = history.slice(-HISTORY_TURNS).filter(turn => turn.question.trim() && isRecent(turn));
  if (!recent.length || recent.at(-1)?.clarification) return [];
  if (!dependsOnHistory(question, recent.at(-1)?.question ?? "")) return [];
  let topicIndex = recent.length - 1;
  while (topicIndex > 0 && !recent[topicIndex - 1].clarification &&
    dependsOnHistory(recent[topicIndex].question, recent[topicIndex - 1].question)) {
    topicIndex -= 1;
  }
  return recent.slice(topicIndex);
}

export function buildSearchQuery(question: string, history: HistoryTurn[]) {
  const context = relevantHistory(question, history);
  if (!context.length) return question;
  return [question, ...context.map(turn => normalizeQuestion(turn.question.trim()))].join(" ");
}
