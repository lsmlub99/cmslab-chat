import { describe, expect, it } from "vitest";
import { selectReferencedItems, selectUsedCitations, stripCitationReferences } from "./citations";

const citations = [
  { id: 1, title: "복리후생", sourceUrl: "https://example.com/benefits", page: 1 },
  { id: 2, title: "인사행정 Q&A" },
  { id: 3, title: "복리후생", sourceUrl: "https://example.com/benefits", page: 2 },
];

describe("selectUsedCitations", () => {
  it("keeps only cited sources and collapses chunks from the same document", () => {
    expect(selectUsedCitations("안내입니다. [출처 1], [출처 3]", citations)).toEqual([
      citations[0],
    ]);
  });

  it("does not present search candidates as sources when the reply cites nothing", () => {
    expect(selectUsedCitations("안녕하세요. 무엇을 도와드릴까요?", citations)).toEqual([]);
    expect(selectUsedCitations("어느 가족의 경조사인지 알려 주시겠어요?", citations)).toEqual([]);
  });

  it("drops accidental citation markers on a bare offer to help", () => {
    expect(selectUsedCitations("안녕하세요. 무엇을 도와드릴까요? [출처 1]", citations)).toEqual([]);
    expect(selectUsedCitations("안녕하세요. 입차 전에 차량을 등록해 주세요. [출처 1]", citations))
      .toEqual([citations[0]]);
  });
});

describe("selectReferencedItems", () => {
  it("preserves all referenced chunks so links can be collected before document deduplication", () => {
    expect(selectReferencedItems("[출처 1], [출처 3]", citations)).toEqual([
      citations[0],
      citations[2],
    ]);
  });
  it("does not expose links from uncited or invalid references", () => {
    expect(selectReferencedItems("어떤 내용을 찾으시나요?", citations)).toEqual([]);
    expect(selectReferencedItems("문의 유형을 알려 주세요. [출처 0], [출처 9]", citations)).toEqual([]);
  });
});

describe("stripCitationReferences", () => {
  it("removes model citation markers without damaging the answer", () => {
    expect(stripCitationReferences("아래 링크에서 확인하세요. [출처 1], [출처 3]"))
      .toBe("아래 링크에서 확인하세요.");
  });
});
