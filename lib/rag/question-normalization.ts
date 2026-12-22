const CORRECTIONS: Record<string, string> = {
  물티수: "물티슈",
  생리데: "생리대",
  에어콘: "에어컨",
  어딧어: "어디 있어",
  어딨음: "어디 있어",
  어딨어: "어디 있어",
  어케: "어떻게",
  어캄: "어떻게 해",
  어덣게: "어떻게",
  얼만데: "얼마야",
  몇명: "몇 명",
  몇시: "몇 시",
  법카: "법인카드",
  막퇴: "마지막 퇴근",
  콰이엇룸: "콰이어트룸",
};

const TYPO_OR_SHORTHAND = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${Object.keys(CORRECTIONS).join("|")})(?=(?:이랑|랑|은|는|이|가|을|를|도|에|에서|으로|로|요)?(?![\\p{L}\\p{N}]))`,
  "gu",
);

/** 확실한 표기만 보정합니다. 팀명, 사번, 금액이나 질문의 의도를 바꾸지 않습니다. */
export function normalizeQuestion(question: string) {
  return question.replace(TYPO_OR_SHORTHAND, word => CORRECTIONS[word]);
}
