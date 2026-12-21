export type HistoryTurn = { question: string; answer: string };

/**
 * 전체 대화는 DB에 남기되, 매 요청에는 최근 대화만 전달해 토큰 사용량과 응답 지연을 제한합니다.
 */
export const HISTORY_TURNS = 6;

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
]);
const FOLLOW_UP_SUFFIX = /(?:에서|한테|에게|하려면|해도|하나요|한가요|하면|인가요|이에요|예요|이야|부터|까지|라고|서|야|은|는|이|가|을|를|도|에|의|로|요)$/u;
const FLOOR = /^\d+층(?:도|은|는|에)?$/u;
const LEAVE_DURATION = /^휴가는?\s+(?:며칠|몇\s*일)(?:이야|이에요|인가요)?$/u;
const LEAVE_TOPIC = /휴가|휴직|연차|월차|경조|결혼|돌아가|장례|출산/u;

function dependsOnHistory(question: string, previousQuestion: string) {
  const words = question.normalize("NFKC").replace(/[^\p{L}\p{N}\s]/gu, " ").trim();
  return Boolean(words) && ((LEAVE_DURATION.test(words) && LEAVE_TOPIC.test(previousQuestion)) || words.split(/\s+/).every(word => (
    FOLLOW_UP_WORDS.has(word) || FOLLOW_UP_WORDS.has(word.replace(FOLLOW_UP_SUFFIX, "")) || FLOOR.test(word)
  )));
}

/**
 * 후속 질문에는 최근 주제와 그 주제에 딸린 후속 질문만 가져옵니다.
 */
export function relevantHistory(question: string, history: HistoryTurn[]) {
  const recent = history.slice(-HISTORY_TURNS).filter(turn => turn.question.trim());
  if (!dependsOnHistory(question, recent.at(-1)?.question ?? "")) return [];
  let topicIndex = recent.length - 1;
  while (topicIndex > 0 && dependsOnHistory(recent[topicIndex].question, recent[topicIndex - 1].question)) {
    topicIndex -= 1;
  }
  return recent.slice(Math.max(topicIndex, 0));
}

export function buildSearchQuery(question: string, history: HistoryTurn[]) {
  const context = relevantHistory(question, history);
  if (!context.length) return question;
  return [question, ...context.map(turn => turn.question.trim())].join(" ");
}
