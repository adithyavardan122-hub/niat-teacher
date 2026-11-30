import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'server-data');
const ROSTER_CSV_PATH = path.join(DATA_DIR, 'niat-students.csv');
const ROSTER_JSON_PATH = path.join(DATA_DIR, 'niat-roster.json');

let rosterMap = new Map();
let rosterLoaded = false;

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function loadRoster() {
  if (rosterLoaded && rosterMap.size > 0) return rosterMap;

  rosterMap = new Map();
  if (!fs.existsSync(ROSTER_CSV_PATH)) {
    console.warn(`⚠️  Official NIAT student roster CSV not found at ${ROSTER_CSV_PATH}`);
    return rosterMap;
  }

  const raw = fs.readFileSync(ROSTER_CSV_PATH, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);

  // Skip header row: Payment user_id,Section,Student Name,NIAT Rolll Number,Student Email,HT. No.,Application ID
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 5) continue;

    const paymentUserId = (cols[0] || '').trim();
    const section = (cols[1] || '').trim();
    const name = (cols[2] || '').replace(/\s+/g, ' ').trim();
    const niatId = (cols[3] || '').trim().toUpperCase();
    const email = (cols[4] || '').trim();
    const hallTicketNo = (cols[5] || '').trim();
    const applicationId = (cols[6] || '').trim();

    if (!niatId) continue;

    rosterMap.set(niatId, {
      paymentUserId,
      section,
      name,
      niatId,
      email,
      hallTicketNo,
      applicationId,
    });
  }

  // Save parsed JSON snapshot for easy inspection
  try {
    const allStudents = Array.from(rosterMap.values());
    fs.writeFileSync(ROSTER_JSON_PATH, JSON.stringify(allStudents, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not write niat-roster.json:', err.message);
  }

  rosterLoaded = true;
  console.log(`📋 Loaded ${rosterMap.size} authorized NIAT students from official roster.`);
  return rosterMap;
}

export function getRosterStudent(niatId) {
  if (!niatId) return null;
  const map = loadRoster();
  return map.get(String(niatId).trim().toUpperCase()) || null;
}

export function isStudentInRoster(niatId) {
  return Boolean(getRosterStudent(niatId));
}

export function getRosterStats() {
  const map = loadRoster();
  const sections = new Set();
  for (const s of map.values()) {
    if (s.section) sections.add(s.section);
  }
  return {
    totalStudents: map.size,
    sections: Array.from(sections).sort(),
  };
}
