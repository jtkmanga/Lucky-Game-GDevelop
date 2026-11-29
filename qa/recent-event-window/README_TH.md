# P5: จำกัดประวัติเหตุการณ์ใน room snapshot โดยไม่ตัด turn audit

Patch ใช้กับ [Integration bbefbd63](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/bbefbd63a50c5cb742827edf3ec0d676978f85ef) และทดสอบในสำเนาชั่วคราวเท่านั้น. รักษา `b1831f81` และแผน Singapore 20/5 เดิม. สร้าง HTML v12 ด้วยตัวเตรียม runtime จาก Integration ที่ตรึง แล้วระบุ path ของ HTML ที่สร้าง. Git, Node พร้อม `pg`, และ PostgreSQL 17 ต้องมีอยู่ในเครื่อง:

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin \\
LUCKY_EVENT_WINDOW_CHECKOUT=/absolute/checkout-at-bbefbd63 \\
LUCKY_EVENT_WINDOW_V12_HTML=/absolute/generated/v12/index.html \\
NODE_PATH=/absolute/existing-runtime/node_modules \\
node --test qa/recent-event-window/native.test.cjs
```

v12 renderer ที่ตรวจเลือก `localGame?.events.slice(-12).reverse()`. Snapshot ปกติเก็บท้าย 40 ข้อความ. Room เก่าเพิ่ง cold resume จะส่งหน้าต่าง 40 รายการโดยไม่แก้ row ในจังหวะอ่าน. เมื่อ commit ตาใหม่ ใช้ snapshot normalized ชุดเดียวสำหรับ room, receipt, expected reconciliation และ broadcast. ไม่เปลี่ยน schema, revision, award ledger, timeout outcome หรือ delete/rewrite receipt เดิม. ข้อความ timeout ของแต่ละตายังอ่านตรงตัวจาก event สุดท้ายของ receipt ตานั้น; roll ยังมี `outcome.events`. นี่คือ UI rendering expression + native storage fixture ไม่ใช่การทดสอบ layout/browser ซ้ำ.

## ผล PostgreSQL 17.12 / 3 fresh clusters

| ตัววัดที่ revision 720 | [หลักฐานเดิม](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/103c78eb1855480a583691071ee531bf1d1755a3) | Candidate (60 ตารุ่นเดิมเพื่อสร้าง row จริง + 660 ตารุ่นจำกัด) |
|---|---:|---:|
| Game-state JSON รวมที่ส่งเข้า store (bytes) | 43,263,614 | 5,179,304 |
| Receipt relation รวม index/TOAST (bytes) | 1,556,480 | 794,624 |
| Reconnect JSON ก่อน framing (bytes) | 119,371 | 7,467 |
| Exact timeout receipts | 720 | 720 |

Candidate ทั้ง 3 รอบให้ขนาดเท่ากัน; local commit p95 **0.823–0.950 ms** (720 ตาต่อรอบ). ความเร็วนี้ไม่ใช่ host latency/billing. เร่งนาฬิกาเพื่อให้ข้ามครบ 720 ไม่ได้รันค้างจริงหลายชั่วโมง. แยกขนาด JSON ออกจากขนาดไฟล์ DB จริง. วัดเฉพาะจุด 720 ก่อนรัน turn/award เพิ่ม ไม่ปนยอดรางวัล.

- ย้าย lease จากรุ่นเก่าที่ revision 60; ตรวจว่า row เดิมไม่ได้ถูกแก้จากการอ่าน; ตัวแสดง 12 ข้อความตรงเดิม. ย้าย lease อีกครั้งที่ revision 720 และเทียบทั้ง state. อ่าน receipt 1–720 และข้อความไทยแบบตรงตัว พร้อมไม่มี awards ในช่วง timeout.
- ทอยปกติสี่ตา แล้วตา Lucky Box +10 โยนข้อผิดพลาดหลัง PostgreSQL ยืนยัน COMMIT ใน fixture: ตัวควบคุมหยุด, ไม่ broadcast state หรือ replay; อ่านใหม่ผ่าน backend อีก PID พบ room และ receipt ตรงกับ snapshot ที่ถูกจำกัดและ ledger เพียงรายการเดียว. ห้องใกล้จบแยกทอยชนะ +10 และรักษาข้อความ roll/win ทั้งสอง.
- ยังไม่ได้วัด mixed rollout, cross-listener feed, hosted disk/egress หรือ 100/10,000 CCU. ก่อนเปลี่ยนรุ่นจริงให้ทดสอบทั้งสอง listener และรักษา audit ตาม revision; rollback คืนตัวเขียนเดิมปลอดภัยต่อรูปแบบ JSON แต่ตัวเขียนเดิมจะเริ่มสะสมข้อความอีกครั้ง. ไม่มีการ Deploy/เปลี่ยนบริการ/เงินจริง, ค่าใช้จ่ายเพิ่ม **$0**.
