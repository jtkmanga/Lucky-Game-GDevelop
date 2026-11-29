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

## Batch plan: 64 observers

Optional lab variant: use the same command with `LUCKY_FEED_BATCH_PLAN=1`. The fixture creates two overlays: A (the original `server.patch` notice candidate) and B (the same patch plus `gift-eligibility.patch`). Gate the historical cursor on the last successfully delivered state explicitly having `giftUsed=false`, and gate SQL on JSON Boolean `true` in the latest committed state. Advance the remembered flag with the sent revision, never because of an old/equal epoch-only feed. This is only an eligibility shortcut: the existing receipt, UID, seat, award and reward still authorize the notification. No indexes, writes or extra application queries were added.

**PostgreSQL 17.12: 3/3 fresh clusters** under the restricted fixture runtime login. Each batch has 64 observers in either 16×4 or 64×1 rooms, with 320 preloaded rooms and 15,360 synthetic receipts total (8 comparisons/cluster; native fenced correctness remains a separate part of the fixture). Compared `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` and the exact result rows. [Raw plan counters](BATCH_PLAN_RESULTS.json):

| Case | Historical node loops A→B (packed / spread) | History node shared buffers A→B (packed / spread) |
| --- | --- | --- |
| Contiguous | 0→0 / 0→0 | 0→0 / 0→0 |
| Gap, before award | 64→0 / 64→0 | 2,184→0 / 2,178→0 |
| Gap, award already seen | 64→0 / 64→0 | 1,088→0 / 1,088→0 |
| Mixed, one new award room | 64→4 / 64→1 | 1,156→136 / 1,105→34 |

Output stayed identical: 64 rows, only the intended recipient got a notice in the mixed case. The `historyBuffers` counter combines shared hit and read for this historical scan node; it is not unique disk writes, service billing, or full-plan buffer use. B's execution time ranged 1.026–1.310ms across these small read-only lab queries. The raw values include total buffers, rounded per-loop rows and times; order alternated between cases, not a formal capacity benchmark. Different storage/workload/cache may change the plan. Regression includes real same-lease and handover commits, fresh resume, duplicate, normal direct delivery, 32-revision edge and 40-entry snapshot. No deploy, $0 additional cloud cost, no change to the pending Singapore 20/5 proof or launch percentages.
