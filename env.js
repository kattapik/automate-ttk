// โหลด .env ด้วย Node เอง (>=20.12) — ไม่มี dependency, ไม่มี .env ก็ทำงานปกติ
try { process.loadEnvFile(); } catch { /* no .env or old node */ }
