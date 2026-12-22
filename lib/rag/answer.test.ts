import { describe, expect, it } from "vitest";
import { buildSearchQuery, HISTORY_TURNS, relevantHistory, resolveQuestion } from "./conversation-context";

describe("conversation context", () => {
  it("keeps enough recent turns for multi-step follow-up questions", () => {
    expect(HISTORY_TURNS).toBe(6);
    const query = buildSearchQuery("그럼 신청은 어떻게 해?", [
      { question: "부모님이 돌아가시면 어떤 지원이 있어?", answer: "경조금과 휴가를 지원합니다." },
      { question: "휴가는 며칠이야?", answer: "5일입니다." },
    ]);
    expect(query).toContain("부모님이 돌아가시면");
    expect(query).toContain("휴가는 며칠이야");
    expect(query).toContain("그럼 신청은 어떻게 해");
  });

  it("does not prepend old context to a clearly independent long question", () => {
    const question = "업무용 차량을 처음 이용하는 절차를 자세히 알려줘";
    expect(buildSearchQuery(question, [
      { question: "연차는 며칠이야?", answer: "근속연수에 따라 다릅니다." },
    ])).toBe(question);
  });

  const mixedHistory = [
    { question: "연차는 며칠이야?", answer: "근속연수에 따라 다릅니다." },
    { question: "주말에는?", answer: "주말은 근무일에서 제외됩니다." },
    { question: "손님 주차 등록은 어떻게 해?", answer: "입차 전에 사전등록합니다." },
    { question: "거기에 뭘 적어?", answer: "부서명과 방문용도를 적습니다." },
  ];

  it.each([
    "물티슈랑 생리대 어디 있어?",
    "6층에 생리대 있어?",
    "휴지 다 썼는데 어디서 가져와?",
    "주말에 손님 차 와 등록해?",
    "주차권 얼마야?",
    "야근하다 에어컨 꺼졌어",
    "월급에 식대 빠진 거야?",
    "그럼 식대는?",
    "휴가는 며칠이야?",
    "그리고 콰이어트룸 둘이 써도 돼?",
    "아까 말고 방문객 주차 등록 알려줘",
  ])("searches a standalone question without unrelated history (%s)", question => {
    expect(buildSearchQuery(question, mixedHistory)).toBe(question);
    expect(relevantHistory(question, mixedHistory)).toEqual([]);
  });

  it.each(["그럼 비용은?", "그건 어디서 해?", "주말도 돼?", "등록은 어떻게 해요?", "6층도?"])(
    "keeps only the latest topic for a follow-up (%s)", question => {
      expect(relevantHistory(question, mixedHistory)).toEqual(mixedHistory.slice(2));
      expect(buildSearchQuery(question, mixedHistory)).toBe(
        `${question} 손님 주차 등록은 어떻게 해? 거기에 뭘 적어?`,
      );
    },
  );

  it.each([
    ["물티수랑 생리데 어딧어?", "물티슈랑 생리대 어디 있어?"],
    ["에어콘 어케 켜?", "에어컨 어떻게 켜?"],
    ["손님 생수 법카 돼?", "손님 생수 법인카드 돼?"],
    ["People&Culture에서 BLD-032랑 16만 원 확인", "People&Culture에서 BLD-032랑 16만 원 확인"],
    ["브랜드코드 X물티수랑?", "브랜드코드 X물티수랑?"],
  ])("corrects only known whole terms (%s)", (question, expected) => {
    expect(resolveQuestion(question, mixedHistory)).toEqual({ question: expected, clarification: null });
  });

  it("asks for the subject when the last topic is stale", () => {
    const staleHistory = mixedHistory.map(turn => ({ ...turn, createdAt: "2025-01-01T00:00:00Z" }));
    expect(resolveQuestion("그거 어케 함?", staleHistory).clarification).toContain("대상이나 상황");
    expect(buildSearchQuery("그거 어떻게 함?", staleHistory)).toBe("그거 어떻게 함?");
    expect(resolveQuestion("그거 어케 함?", mixedHistory).clarification).toBeNull();
  });

  it("asks for a subject when the message has only punctuation or shorthand without a topic", () => {
    expect(resolveQuestion("???", mixedHistory).clarification).toContain("대상이나 상황");
    expect(resolveQuestion("ㅇㅇ", []).clarification).toContain("대상이나 상황");
    expect(resolveQuestion("SCM", []).clarification).toBeNull();
  });

  it("asks which registration and uses the user's reply as the subject", () => {
    const { clarification } = resolveQuestion("등록 어케 해?", mixedHistory.slice(0, 2));
    expect(clarification).toContain("방문 차량 등록");
    expect(clarification).toContain("모바일 출입 앱 등록");
    const history = [{ question: "등록 어케 해?", answer: clarification!, clarification: true }];
    expect(resolveQuestion("주차요", history)).toEqual({
      question: "방문 차량 주차 등록은 어떻게 하나요?", clarification: null,
    });
    expect(relevantHistory("그거 어떻게 해?", history)).toEqual([]);
    expect(resolveQuestion("등록 어케 해?", mixedHistory).clarification).toBeNull();
  });
});
