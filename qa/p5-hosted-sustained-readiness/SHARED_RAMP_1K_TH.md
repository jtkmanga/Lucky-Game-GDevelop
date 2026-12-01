# P5: 1,000 ผู้เล่นบน PostgreSQL ฐานเดียว (ทดสอบสั้นในเครื่อง)

ผ่านบน candidate แบบ **5 listeners × 200 WebSockets / pool 2 ต่อ listener**, ใช้ PostgreSQL 17.12 ฐานชั่วคราวเดียว ร่วมคิว, การส่งเทิร์นข้าม listener และตัวนับ receipt ชุดเดียว. ทดสอบผ่านเครือข่าย loopback ด้วย ticket สังเคราะห์ ไม่ได้ใช้ Google, Supavisor หรือ Railway. ไม่ได้ใช้ 10 ฐานเหมือน [รอบก่อน](CELL_RAMP_1K_TH.md). ใช้ scope 1,000 คน / 250 ห้องพร้อมกัน / 3,000 ห้องสะสม / 200,000 receipts สำหรับเครื่องทดสอบเท่านั้น; มีตัวปฏิเสธเมื่อพยายามใช้ entry สำหรับ deploy และใช้ได้กับฐาน local เท่านั้น.

| ผู้เล่นพร้อม | ห้องครบ | เวลาเพิ่มของขั้นนั้น | p95 จาก Join ถึง state แรกเฉพาะคนที่เพิ่ม |
|---|---:|---:|---:|
| 100 | 25 | 1,839 ms | 1,490 ms |
| 300 | 75 | 2,552 ms | 1,531 ms |
| 600 | 150 | 3,982 ms | 1,609 ms |
| 1,000 | 250 | 7,023 ms | 2,326 ms |

- ขณะทดสอบเล่นและตรวจ DB ที่ 1,000 คนกินเวลา ~15.25 s. สองช่วงสั่งทอยที่วางให้ห้องเริ่มห่างกัน 20 ms; ไม่ใช่อัตราต่อเนื่อง 50 ครั้ง/วินาทีที่พิสูจน์แล้ว. **500 คำสั่ง / 500 ผลครบสี่ที่นั่ง / 500 receipts / 500 revisions / ตัวนับ 500**, 0 skips ในช่วงวัด. p50/p95/p99/max จากสั่งถึงได้ผลครบทั้งสี่ **246/342/366/380 ms**.
- พบ writer connections สูงสุดจากการสุ่มทุก ~100 ms **10**. ตัววัด pool ทั้ง 5 ตัวจับได้ 13,009 checkouts, 0 checkout errors ที่รายงาน, p95 ราย listener 31.05–38.62 ms, p99 73.41–92.18 ms, max สูงสุด 241.88 ms. คิวรอสูงสุด 15 รายการต่อ listener ตามตัวอย่าง pool. ค่าเหล่านี้รวมช่วงขึ้นห้องและช่วงเล่น ไม่ใช่เวลา SQL หรือข้อสรุปว่าฐานข้อมูลอิ่ม. Join p95 สูงขึ้นเมื่อเพิ่มจาก 600 เป็น 1,000; ควรแยกเวลาคิวจับคู่จากเวลารอ connection ในรอบต่อไป.
- ปิด listener 5/5 และตรวจ DB ชั่วคราวหลังล้าง: 0 schema/role/session ของงานทดสอบ, sentinel สคีมาปกติอยู่ครบ; cluster ถูกหยุดและลบ. UI v12, Production และระบบเงินจริงไม่เปลี่ยน, **$0 เพิ่ม**. ไม่ยกระดับความพร้อมเปิดจริงจากผลทดสอบสั้นในเครื่อง.
- [ผลดิบ](operator/shared-ramp-1k/results.json), [สร้าง profile ทดสอบเท่านั้น](operator/shared-ramp-1k/build.py), [ตัวควบคุม](operator/shared-ramp-1k/ramp.cjs). เริ่มจาก candidate ที่ประกอบตาม [หลักฐาน 1K แบบแยกฐาน](CELL_RAMP_1K_TH.md), สร้าง output ใหม่ด้วย `python build.py <candidate-runtime> <pinned-catalog-dir> <output-dir>`, จากนั้นใช้ `run.sh` พร้อม `PGBIN`, `NODE_PATH`, `LUCKY_LOCAL_RUNTIME=<output-dir>/runtime`, `LUCKY_LOCAL_CATALOG=<output-dir>/catalog` และ `LUCKY_LOCAL_CELLS=1`. SHA256 listener `fc99ae7a6c21441e804e787258a437383c49b0260f7228083ee18a02694f29a2`; catalog prepare `ecd45fdd7f2bdbcee9e964e3719fd17ea8ffd86b39f6264160d7d73dbac47c96`.

**ยังไม่พร้อมเสนอ deploy 1,000 คนจากผลนี้:** 5×200 เต็มพอดีเมื่อกระจายเท่ากัน ไม่เหลือช่องสำหรับ routing เอียงหรือ listener หลุด. ขั้นถัดไปคือซ้อมกระจายไม่เท่ากันและ reconnect/replacement ภายใต้งบ pool พร้อมวัดเวลาคิวและทดสอบต่อเนื่องเพื่อเก็บพื้นที่, WAL และ egress ก่อนเสนอ topology และงบ Railway ใหม่. ผลนี้ไม่ใช่หลักฐาน 1,000 คนบน Railway หรือเป้าหมาย 10,000 คน.
