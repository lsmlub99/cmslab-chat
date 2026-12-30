import type { HistoryTurn } from "./conversation-context";

export const MAX_SLACK_CITATIONS = 5;
export const GREETING_REPLY = "안녕하세요! 연차, 사내 IT, 신사옥 이용 등 궁금한 내용을 물어봐 주세요.";
export const NUMBERED_CLARIFICATION = "어떤 항목인지 확인할 수 없어요. 문서 제목이나 설명이 필요한 항목을 알려 주세요.";
const WHICH_LIST = "앞 답변의 항목 번호인가요, 아래 ‘근거 문서’ 번호인가요? 예를 들어 ‘근거 문서 1번 설명’이라고 알려 주세요.";

export function isGreeting(question: string) {
  return /^(?:안녕(?:하세요|하십니까)?|하이|헬로|hi|hello|hey)[\s.!?~]*$/iu.test(question.trim());
}

export function resolveNumberedFollowup(question: string, history: HistoryTurn[] = []) {
  const last = history.at(-1);
  const previous = last?.clarification && last.answer === WHICH_LIST ? history.at(-2) : last;
  const prefix = question.normalize("NFKC").trim().match(
    /^(?:(?:그럼|그리고)\s+)?(?:(근거\s*문서|출처|문서|답변|항목)\s*)?((?:\d{1,3}\s*번\s*(?:[,.·/、]|과|와|이랑|랑|및|하고|~|-)?\s*)+)(.*)$/u,
  );
  if (!prefix || !/^(?:(?:설명|요약|알려|보여|자세|다시|무슨|뭐|정리|비교|내용|차이|궁금|은|는|이|가|을|를|도|요|뭔|어떤)|[.!?]|$)/u.test(prefix[3])) return null;
  const range = prefix[2].trim().match(/^(\d+)\s*번\s*[~-]\s*(\d+)\s*번$/u);
  const numbers = [...new Set([...prefix[2].matchAll(/(\d+)\s*번/gu)].map(match => Number(match[1])))];
  if (range && Number(range[2]) - Number(range[1]) >= 0 && Number(range[2]) - Number(range[1]) < MAX_SLACK_CITATIONS) {
    numbers.splice(0, numbers.length, ...Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i));
  } else if (/[~-]/u.test(prefix[2])) {
    return { clarification: NUMBERED_CLARIFICATION };
  }
  if (!previous || previous.clarification || previous.isFallback || isGreeting(previous.question) ||
    (previous.createdAt && Date.now() - Date.parse(previous.createdAt) > 30 * 60 * 1000)) {
    return { clarification: NUMBERED_CLARIFICATION };
  }

  const bodyHasNumbers = /^[ \t]*\d{1,3}[.)][ \t]+/mu.test(previous.answer);
  const sourceLabel = prefix[1] && !/^(?:답변|항목)$/u.test(prefix[1]);
  const bodyLabel = /^(?:답변|항목)$/u.test(prefix[1] ?? "");
  const sources = previous.citations?.slice(0, MAX_SLACK_CITATIONS) ?? [];
  if (!sourceLabel && !bodyLabel && bodyHasNumbers && sources.length) {
    return { clarification: WHICH_LIST };
  }
  if (bodyLabel || (!sourceLabel && bodyHasNumbers && !sources.length)) {
    const items = [...previous.answer.matchAll(/^[ \t]*(\d{1,3})[.)][ \t]+([^\n]+(?:\n(?![ \t]*\d{1,3}[.)][ \t]+)[^\n]+)*)/gmu)];
    const matches = numbers.map(number => items.filter(item => Number(item[1]) === number));
    if (matches.every(group => group.length === 1)) {
      return { question: `앞 답변의 다음 항목을 근거 문서 범위 안에서 쉽게 설명해 주세요. 요청: ${question}\n${matches.map(group => `${group[0][1]}. ${group[0][2]}`).join("\n")}`, citations: sources };
    }
    return { clarification: NUMBERED_CLARIFICATION };
  }
  const selected = numbers.map(number => sources.find((citation, index) => (citation.position ?? index + 1) === number));
  if (!selected.every(citation => citation !== undefined)) return { clarification: NUMBERED_CLARIFICATION };
  return {
    question: `앞 답변에 표시된 근거 문서 중 다음 자료를 요청에 맞게 설명해 주세요. 요청: ${question}\n${selected.map((citation, i) => `${numbers[i]}번 ${citation.title}`).join("\n")}`,
    citations: selected,
  };
}
