# P5: ทดสอบ 20→100 สายก่อน handshake และเล่นห้องตัวอย่างจนชนะ

## ขอบเขตและวิธีทำซ้ำ

ใช้ runtime จาก `ac871876e45b3885de3ee8f6719e414c5073c5b8` แบบ packaged, Node 24.22.3 / PostgreSQL 17.12 แบบใช้ครั้งเดียว, สอง listener, credential จำลองเฉพาะชุดทดสอบ และเพิ่มเวลาตอบ SQL ฝั่งไคลเอนต์ 3ms. ใช้ gameplay, queue, room feed, mailbox และการบันทึกคะแนนจริงของ runtime; **ไม่ใช่ Google, browser, Supabase หรือ Railway จริง**. นักทดสอบทำใน isolated checkout ไม่แก้ main/Production/UI v12 ไม่เปิด Codespaces ไม่ Deploy ไม่ใช้เงินจริง ค่าใช้จ่ายคลาวด์เพิ่ม **$0**.

บน disposable checkout ของ exact runtime ให้คัดลอก `qa/p5-capacity-ramp-d15/` จาก branch หลักฐาน (ต้องเป็น version ที่มี two-listener support), แล้วใช้ `git apply --check` และ apply [patch paced เดิม](./P5_PACED100_QA.patch) ก่อน [patch integration นี้](./P5_PACED100_INTEGRATION_QA.patch). เตรียม package และ install ตาม lockfile; รัน:
```sh
PGBIN=/path/to/pg17/bin NODE_PATH="$PWD/railway-runtime/node_modules" \
  LUCKY_QA_QUEUE_CASE=paced LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh
```
ตรวจ apply/cmp จาก blob ของ QA ต้นทางและยืนยัน hash ของ server, queue, engine และ game store เท่ากับ runtime ที่ pin. ขั้นแรกเพดานเดียวรวมสอง listener: WS เปิด 20 / identity ตรงที่นั่ง 20 / 5 ห้องพร้อม. เมื่อผ่านจึงทยอยเพิ่มทีละ 20 ถึง 100 / 25 ห้อง, ส่ง roll พร้อมกัน 25 ห้องทีละรอบรวม 4 รอบ. ตรวจ UID ของที่นั่งด้วยฐานข้อมูลและตรวจ snapshots ทุกที่นั่ง; ตัว runner เองไม่สร้าง credential สำหรับ host.

ก่อนทอย เลือกหนึ่งห้องที่ข้าม listener จากดัชนี fixture ต่ำสุด ตัดสินก่อนเห็นผลลูกเต๋า. เมื่อจบช่วง 4 ตาทุกห้อง ปิดสายของอีก 24 ห้องและเล่นเฉพาะห้องตัวอย่างด้วย **ลูกเต๋าของ server** จนจบหรือถึงเพดาน 200 ตารวม / 130s ของช่วงต่อ. ต้องเห็น final board ตรงกันทั้งสี่, ชนะที่ 100, deadline ว่าง, ห้อง `finished`, receipts ต่อเนื่อง, +10 คนที่ชนะครั้งเดียว, และ Lucky Box ไม่เกินหนึ่ง event ตรงกับผู้เล่น/คะแนนใน game state และ ledger หากเกิด. ห้องไม่จบภายในขอบเขตไม่ถือว่าผ่าน checkpoint terminal. ไม่รวม 24 ห้องที่ยัง `playing` ก่อนทิ้งฐาน QA เป็นห้องชนะหรือเป็นห้องที่เกมปิดโดย cutoff.

## การตัดสินใจ workload และ hosted gate

- แยก **สั้นทุกห้อง** (ความจุ/การกระจาย state) ออกจาก **จบเองหนึ่งห้อง** (terminal/คะแนน). แบบจำลองลูกเต๋ายุติธรรมของ map 1 ให้เร็วสุด 25 ตา median 70 p95 119 (ผู้เล่นไม่ข้ามตา); 5/25 ห้องต้องประมาณ 146/172 ตาต่อห้องเพื่อให้โอกาสจบพร้อมกัน ≥95% ภายใต้สมมติฐานห้องอิสระ. ตัวเลขนี้ใช้จัด workload เท่านั้น ไม่ใช่ SLA, เวลาเล่นจริง หรือค่าใช้จ่าย. ทอย 4 ตาไม่เคยยืนยัน terminal.
- ยังไม่เปิด hosted. เริ่มออกแบบเฉพาะ **20 สาย/5 ห้อง** ที่ Singapore ตามหลักฐานเดิมก่อน; 100 สาย/25 ห้องต้องมีผลและ scope เพิ่ม. ใช้ identity จำลองที่แยกจาก Google roster เดิม และ QA namespace/isolated datastore ที่ไม่แตะตารางจริงด้วยสิทธิ์กว้าง. Writer ห้องเดียวเดิมคงไว้ ห้ามเพิ่มสิทธิ์หรือเปลี่ยน desired metadata บน Staging เดิม.
- เงื่อนไขก่อนเสนอ deploy: exact source, role แยกไม่ inherit, immutable allowlist ของ run/UID/room slots, จำกัดสร้างห้องและจองสมาชิกแบบ atomic ข้าม listener, cutoff ที่ทั้ง admission และฐานบังคับเองเมื่อ runner หาย, ปฏิเสธคะแนน/receipt นอกขอบเขต, ทดสอบ rollback โดยรักษา synthetic sentinel ขอบนอก, ยืนยันไม่มี writer/session/route ค้าง. ก่อนเปิด hosted ต้องมี target ที่ไม่เปิดสาธารณะ, วงเงินเฉพาะรอบใหม่, hard stop และ cleanup ที่ยืนยันได้; งบ Singapore Free4 เดิมใช้แล้ว. ข้อมูล local ไม่เพียงพอประเมินต้นทุน hosted, 100 hosted CCU, soak หรือ 10,000 CCU.

## ผลยืนยัน 29 พ.ย. 2026 เวลาไทย

- **Controller 6/6; integration 3/3.** ทุกครั้ง 20/5 ก่อนปล่อย → 100/25, 100 roll receipts และ 400 state deliveries ช่วงสั้น, SQL errors / waiting / mailbox ค้าง = 0. n=25 ห้องต่อรอบ: p95 ห้องพร้อม **835–997ms** (max รวม 1,087ms); n=100 ห้อง-ตาต่อรอบ: p95 ทอยถึงทุกจอ **508–512ms** (max รวม 515ms). ช่วงทดสอบความจุ **5.943–6.299s** ในเครื่อง รวมเปิดสายและ join ที่แบ่งระลอก. เวลา join นับจากส่ง join ของระลอก ไม่ใช่จาก Google/หน้าเว็บ.
- ห้องตัวอย่างจบ **3/3** ที่ **64, 86, 46** ตา (map 1); เวลาช่วงเล่นต่อ **15.262 / 20.922 / 10.719s** ตามลำดับ. ทุกห้องมีผู้ชนะได้ +10 หนึ่งรายการ, หนึ่งรอบมี Lucky Box หนึ่งรายการตรงกับ receipt และ ledger, สองรอบไม่มี. ไม่ได้ใช้ไอเทม ไม่ได้ทดสอบทุก map หรือพฤติกรรมเมื่อผู้เล่นหยุดเล่น.
- แต่ละรอบก่อนเก็บกวาด: จบตามเกม **1**, ปิดตาม cutoff ในเกม **0**, ยัง `playing` **24**. หลังเก็บกวาด: connections/reservations = 0, workers สองตัวหยุด และ PostgreSQL/scratch ถูกถอดในทุกครั้ง. ไม่ได้แปลง 24 ห้องนั้นเป็น `closed` หรือพิสูจน์ hosted cutoff.
- เริ่มรันทดสอบแล้วเจอ assertion ผิดใน test: `award_events` ใน receipt ไม่เก็บ `gameId` ซ้ำ เพราะมี room ID ในแถวอยู่แล้ว. แก้การตรวจตาม schema และยังตรวจ `gameId` ใน ledger โดยตรง ไม่แก้ runtime. ผลด้านบนเป็นสามรอบจากโค้ด QA รุ่นที่แก้แล้ว.
- [ข้อมูลรวมแยกรอบ](./P5_PACED100_INTEGRATION_RESULTS.json). P0–P6 คงเดิม **79% โค้ด / 87% ทดสอบ / 55% พร้อมจริง** (79.20 / 87.35 / 55.37); ยังไม่ใช่ผลตรวจรับ hosted.

Regression ของชุด sync เดิม **4/4** ผ่านหลังปรับทางเปิดสายร่วม (paced ถูก skip ในคำสั่ง regression เพราะรันแยกแล้ว); PostgreSQL และ scratch ถูกถอดตามเดิม.
