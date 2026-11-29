# P5: แจ้ง Lucky Box เมื่อ listener อ่านข้าม revision

QA แยกจากรุ่น Singapore 20/5. ใช้ Node, Git, `pg` ที่ติดตั้งอยู่ และ PostgreSQL 17.12 ในเครื่อง; test อ่าน blob pins ก่อนรัน. Private source root คือ `private-sg20-dist` ของ [b1831f81](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/b1831f8182e2871c60a051b80e58be1d55917815). SQL setup จาก [bbefbd63](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/bbefbd63a50c5cb742827edf3ec0d676978f85ef) และ rename schema ในฐาน fixture ชั่วคราวเท่านั้น. สร้าง HTML v12 เดิมด้วย runtime generator ก่อนรัน:

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin \\
LUCKY_FEED_PRIVATE_CHECKOUT=/absolute/b1831f81/private-sg20-dist \\
LUCKY_FEED_SCHEMA_CHECKOUT=/absolute/bbefbd63 \\
LUCKY_FEED_V12_HTML=/absolute/generated/v12/index.html \\
NODE_PATH=/absolute/existing-runtime/node_modules \\
node --test qa/lucky-feed-notice/native.test.cjs
```

**แนวทาง:** ติดตาม revision ล่าสุดแยกตาม observer เมื่อยังต่ออยู่. เมื่อข้ามมากกว่า 1 revision ค้นเฉพาะถึง 32 receipt ล่าสุดใน room เดียว ที่ใหม่กว่า cursor ของ observer และตรง verified UID/seat/award และ reward ใน receipt จริง. เพิ่มได้เพียง one optional notice ต่อ observer row; ไม่เปลี่ยน roll event หรือ latest room state/deadline และไม่ใช้ catch-up เขียนคะแนน. ตัวอ่านไม่ส่ง notice ให้ fresh join/resume ที่ยังไม่มี cursor. ไม่สอด notice ซ้ำเมื่อ roll event ล่าสุดแจ้งเอง; UI hook ใช้ dialog เดิมและกันหนึ่ง Lucky Box ต่อห้องตามกติกา. เมื่อชนกับหน้าชนะของผู้รับ hook ใช้ toast เดิมเพื่อให้หน้าชนะยังแสดง; ควรทดสอบกรณีนี้ใน live UI ก่อนเปิด. ข้ามเกินหน้าต่างอาจไม่ได้ popup แต่คะแนนไม่หาย. ไม่รับประกัน exactly-once ข้ามการปิดหน้า/ย้าย socket ที่ไม่มี cursor.

**3/3 ผ่าน:** PostgreSQL จริงจากสองกรณี (lease เดิม และย้าย lease A→B), กล่อง +10 ตาที่ 1 และ timeout ตาที่ 2, ไม่มี poll ของ observer เป้าหมายคั่นกลาง. รุ่นเก่าไม่ได้แจ้งแม้คะแนนและ board ตรง. Candidate ส่งแจ้งหนึ่งครั้งเฉพาะ seat 0, latest revision 2/board/deadline ตรง, ledger 1 แถว, duplicate poll/packet ไม่แจ้งซ้ำ, seat อื่นและ fresh resume ไม่ได้ notice. ทดสอบ direct roll ผ่าน UI handler, พอดี 32 revisions แล้วยังอ่านได้และเกินแล้วหยุด, รวมกับ snapshot ที่จำกัด 40 รายการ (fixture ใช้การตัดแบบเดียวกัน ไม่ใช่รวมสองแพตช์เข้ารุ่น production). เปิดฐาน loopback/SCRAM แยกแล้วล้างครบ. เวลารวม fixtures 0.95–1.16s (n=3) ไม่ใช่ latency ของผู้เล่นจริง.

รันจริงเฉพาะ transaction, feed query, และ server/HTML handlers; จำลอง WebSocket/DOM และไม่แก้ layout. ก่อนเสนอ scope ใหม่ ควรตรวจ query plan/batches และติด integration สอง process พร้อม browser จริง. ไม่ deploy, ไม่เปลี่ยน pin Singapore, เพิ่ม **$0**, ไม่แตะ Supabase, Production, UI ที่ใช้งาน หรือเงินจริง.
