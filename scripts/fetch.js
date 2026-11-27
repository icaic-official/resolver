// CLI: download the contest configured in data/settings.json (or CONTEST_ID / YANDEX_TOKEN env)
// into the cache, e.g. right after the contest ends:  npm run fetch [-- <contestId>]
import { fetchContestData } from '../lib/yandex.js';
import { loadSettings, saveCache } from '../lib/store.js';

const s = await loadSettings();
const contestId = process.argv[2] || s.contestId;
if (!contestId || !s.token) {
  console.error('Need a contest ID (argument, CONTEST_ID, or admin page) and a token (YANDEX_TOKEN or admin page).');
  process.exit(1);
}
try {
  const data = await fetchContestData(s.token, contestId, { log: (m) => console.log(m) });
  await saveCache(data);
  console.log(`Cached "${data.contest.name}": ${data.problems.length} problems, ${data.participants.length} participants, ${data.submissions.length} submissions.`);
  data.warnings.forEach((w) => console.warn('warning:', w));
} catch (e) {
  console.error('Fetch failed:', e.message);
  process.exit(1);
}
