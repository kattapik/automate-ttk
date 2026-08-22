# TTM Auto Book

เครื่องมือช่วยจองบัตร Thai Ticket Major — เปิดหน้าเว็บผ่าน Edge/Chrome ที่รันอยู่แล้ว (CDP)
แล้วช่วยเฝ้าคิว / เช็คโซนที่ว่าง / กดเลือกที่นั่งตามโซนที่ระบุ

> ใช้กับบัญชีของตัวเอง ต้อง login ใน browser ให้เรียบร้อยก่อน — สคริปต์ไม่ยุ่งกับ credential ใด ๆ

## ต้องมีก่อน

- Node.js 20.12+ (ใช้ `process.loadEnvFile` ของ Node เอง)
- Microsoft Edge หรือ Chrome
- login เว็บ TTM ไว้ใน browser profile ที่จะใช้

## เริ่มใช้งาน

1. **เปิด browser พร้อม remote debugging** (ปิด Edge ให้หมดก่อน):

   ```bat
   "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --remote-debugging-port=9222 --user-data-dir="%CD%\.edge-profile"
   ```

   แล้ว login TTM ในหน้าต่างนี้

2. **รันเซิร์ฟเวอร์**

   ```bat
   run.bat
   ```

   (หรือ `npm install` แล้ว `node server.js`)

3. เปิด <http://localhost:3456>

## หน้า UI มี 3 ส่วน

| ส่วน | ทำอะไร |
|------|--------|
| **Auto Book** | ใส่ URL หน้า `zones.php` + โซนที่อยากได้ → กด GO ให้ไล่หาที่นั่ง |
| **Zone Check** | ใส่ URL หน้า zones → ไล่เช็คทุกรอบว่าโซนไหนเหลือกี่ที่ |
| **Queue** | เปิดหลายแท็บเข้าห้องรอคิว แล้วเฝ้ากดปุ่มยืนยันให้อัตโนมัติ + แจ้งเตือนเมื่อผ่านคิว |

### ช่องกรอกใน Auto Book

- **Zones** — โซนที่ต้องการ เช่น `E2P,E2Q` หรือช่วง `E1D:E1G` (เว้นว่าง = ทุกโซน)
- **Except** — โซนที่ไม่เอา รูปแบบเดียวกับ Zones
- **Name** — ชื่อสำหรับกรอกหน้าลงทะเบียนผู้ถือบัตร (ถ้ารอบนั้นบังคับ)
- **Watch** — ถ้ายังไม่มีที่นั่ง ให้วนหาซ้ำเรื่อย ๆ แทนการหยุด

## รันจาก command line

```bash
node auto_book.js "<zones.php URL>" [zones] [--except E1A,E1B] [--name "ชื่อ นามสกุล"] [--watch]
node queue_manager.js [จำนวนแท็บ]   # เฝ้าคิวอย่างเดียว ไม่ต้องเปิด UI
```

## ตั้งค่า (ไม่บังคับ)

ทุกค่ามี default เดิมอยู่แล้ว ไม่มีไฟล์ `.env` ก็รันได้ปกติ

```bash
cp .env.example .env
```

| ตัวแปร | default | ความหมาย |
|--------|---------|----------|
| `PORT` | `3456` | พอร์ตของ UI |
| `CDP_URL` | `http://127.0.0.1:9222` | ที่อยู่ remote debugging ของ browser |
| `QUEUE_URL` | (URL งานตัวอย่าง) | ห้องรอคิว default ของแท็บ Queue |
| `NUM_TABS` | `5` | จำนวนแท็บของ `queue_manager.js` |
| `POLL_MS` | `2000` | ความถี่ในการอ่านสถานะคิว |
| `RETRY_MS` | `120` | หน่วงระหว่างรอบสแกนที่นั่ง |
| `SEATS_WANTED` | `1` | จำนวนที่นั่งที่ต้องการ |

`.env` ถูก gitignore ไว้แล้ว

## ไฟล์ในโปรเจกต์

```
server.js         HTTP + SSE server, endpoint /book /queue /check-avail
ui.html           หน้าเว็บทั้งหมด (ไฟล์เดียว ไม่มี build step)
auto_book.js      ตรรกะหาและเลือกที่นั่ง (รันเป็น child process)
queue_manager.js  เฝ้าคิวแบบ standalone
env.js            โหลด .env
run.bat           ตรวจ node → npm install → start server
```

## ปัญหาที่เจอบ่อย

- **`Edge CDP not available`** — ยังไม่ได้เปิด browser ด้วย `--remote-debugging-port=9222` หรือมี Edge เดิมค้างอยู่ (ปิดให้หมดก่อน)
- **`NOT_LOGGED_IN`** — profile ที่เปิดยังไม่ได้ login TTM
- **`CLOSE_SALE`** — รอบนั้นปิดขายแล้ว
- **`มีงานอื่นกำลังทำงานอยู่`** — มี job ค้าง ให้ refresh หน้าเว็บ (รันได้ทีละ job)
