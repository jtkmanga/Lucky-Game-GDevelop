# P5: แยก traffic ฐานข้อมูลและทดสอบจบ–เริ่มใหม่ที่ 1,000 คน

**ผ่านในเครื่อง**: 1,000 WebSockets, 250 ห้อง Free4, 5 listeners × pool 2 และ PostgreSQL 17.12 ฐานเดียว จาก candidate [ROLL_READY_1K_TH](ROLL_READY_1K_TH.md). ทดสอบ **150 วินาที** นัดทอยทุก 2.5 วินาที/ห้อง (เป้าหมาย 100/s เร็วกว่า [รอบ 60 วินาที](STEADY_1K_60S_TH.md) สองเท่า) เพื่อให้เกิดการจบและเริ่มเกมใหม่. ไม่ใช้ Railway, Supavisor, OAuth หรือข้อมูลจริง.

- **15,000 โอกาส:** ส่งจริง 14,998; 14,967 ส่งผลครบสี่ที่นั่งก่อน cutoff และ 31 ได้ผลหลัง cutoff; 2 ข้ามเพราะงานห้องเดิมยังค้าง ไม่พบ roll error. จำนวน socket ต่ำสุดที่สุ่มวัด 1,000 และไม่พบ socket ปิดก่อนจบ. ความหน่วง roll p50/p95/p99/max **277/400/512/901 ms** รวมช่วงรอผลที่ขอบเวลา.
- **จบเกมและเริ่มใหม่ 87/87:** DB มี 337 ห้องสะสม = 250 แรก + 87 ห้องใหม่, ชนะ +10 จำนวน 87. DB **14,998 receipts = revisions = ตัวนับ**, 0 timeouts; writer ที่สุ่มวัดสูงสุด 10, 48,772 checkouts ในช่วงวัดและไม่มี checkout error. ใช้ WebSocket เดิมและทดสอบ serial rematch เพื่อไม่ให้กลุ่มผู้เล่นสังเคราะห์ปะปน; ไม่ใช่ผลทดสอบ burst rematch พร้อมกัน.
- ฐานข้อมูลโต 31.34 MB, WAL ที่สร้าง 72.65 MB ไม่ใช่พื้นที่ WAL คงค้าง. WebSocket payload ส่งให้ผู้เล่น 210.63 MB (เฉพาะ 150 s). PostgreSQL protocol รับที่ game listeners **263.20 MB**, ส่งกลับฐาน **202.12 MB**. MB เป็นหน่วยฐานสิบ.

## Traffic PostgreSQL → game listeners

| หมวดที่วัด (DataRow bytes) | จำนวนแถว | MB |
|---|---:|---:|
| Feed แบบ batch ที่มี game state | 45,671 | 163.36 |
| Feed แบบ batch ที่ไม่มี game state ใหม่ | 380,164 | 79.30 |
| Feed ที่ขอหนึ่งรายการและมี game state | 656 | 0.60 |
| DataRow อื่นทั้งหมด | 81,427 | 9.37 |
| Protocol ส่วนที่ไม่ใช่ DataRow | — | 10.58 |

**Feed รวม 243.25 MB หรือ 92.4% ของ PostgreSQL → listener.** แถวไม่มี game state ใหม่ยังใช้ 79.30 MB หรือ 30.1% ของขาลงทั้งหมด; นับจาก `game_state IS NULL` ไม่ได้แปลว่า lease/pulse ไม่มีการเปลี่ยนแปลง. ตัววัดแยก query ด้วยรูปคำสั่งใน pg ที่ปักรุ่นไว้และนับความยาว DataRow protocol โดยไม่เก็บค่าฟิลด์. `one` หมายถึงชุด input หนึ่งรายการ. ส่วนต่างคือ framing/metadata/ข้อความ protocol อื่น. Socket bytes ไม่รวม TLS และไม่ใช่บิล egress ของผู้ให้บริการ; ไม่ควรคูณเป็นค่าใช้จ่ายรายเดือน.

**งานถัดไป:** ทดลองส่งผล feed แบบกะทัดรัด (อ้างตำแหน่ง request แทนการส่ง UUID สองตัวซ้ำ และละข้อมูลที่ไม่จำเป็นเมื่อ revision เดิม) แล้ว A/B ภายใต้โหลดเท่ากัน ตรวจว่า membership, lease recovery, การพร้อมทอย และ terminal state ยังถูกต้องก่อนเสนอ hosted. ใช้ [ผลดิบ](operator/egress-churn-1k/results.json), [runner](operator/egress-churn-1k/ramp.cjs), [ตัววัด protocol](operator/egress-churn-1k/preload.cjs); รันเหมือน steady local แต่ `LUCKY_LOCAL_STEADY_SECONDS=150 LUCKY_LOCAL_TICK_MS=2500`. ปิด listeners 5/5, ล้าง scope และเก็บ sentinel ปกติไว้ครบ. ไม่มีค่าบริการเพิ่ม / ไม่แตะ Production, Staging จริง, UI v12 หรือระบบเงินจริง. P0–P6 คงเดิม.
