// Run with Node 22.18+ from the repository root:
// node scripts/check-building-faq.mjs
// This checks the shared shortcut before retrieval, without calling the app or a provider.
import { answerCompanySupportQuestion } from "../lib/company-support.ts";

const questions = [
  "회사 주소가 어디야?",
  "가까운 지하철역은 어디야?",
  "전기차로 출근하면 주차할 수 있어?",
  "방문객 주차 등록은 어떻게 해?",
  "택배는 어디에서 받아?",
  "퀵서비스는 몇 층에서 받아?",
  "콰이어트룸 예약은 어떻게 해?",
];

for (const question of questions) {
  const shortcut = answerCompanySupportQuestion(question);
  if (shortcut) {
    console.error(`FAIL: ${question} (${shortcut.category}) — 지식 검색 전에 응답합니다.`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${question} — 지식 검색 경로로 진행합니다.`);
  }
}
