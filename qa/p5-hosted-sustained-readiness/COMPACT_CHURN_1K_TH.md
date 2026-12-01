# P5: รุ่นย่อที่ 1,000 คนพร้อมเกมจบ/เริ่มใหม่

**ผ่านในเครื่อง 150 วินาที**: candidate compact feed, PostgreSQL 17.12 ฐานเดียว, 5 listeners × pool 2, 1,000 sockets, 250 Free4 ห้อง, หนึ่งโอกาสทอย/2.5 s/ห้อง. ใช้ WebSocket จริงในเครื่องและ ticket สังเคราะห์. ไม่ใช่ Railway, Supavisor หรือ OAuth.

- ส่ง **15,000/15,000** โอกาส. ได้ผลครบสี่ที่นั่งในช่วงเล่น 14,972 และหลัง cutoff 28; ไม่มี skip, roll error หรือ socket หลุดโดยไม่คาดหมาย. ผลทอย p50/p95/p99/max: **280/404/490/745 ms**.
- จบและเริ่มเกมใหม่ **80/80**, DB มี 330 ห้องสะสม (250 แรก + 80 ใหม่), 80 รางวัลชนะ +10, **15,000 receipts = revisions = cap counter**, 0 timeouts. writer สูงสุดที่สุ่มวัด 10, 48,628 pool checkouts ไม่มี error. ปิด 5 listeners และล้างฐานชั่วคราวครบ.
- PostgreSQL ลงที่ listener **222.99 MB** (เทียบ [รุ่นเดิม 150 s](EGRESS_CHURN_1K_150S_TH.md) 263.20 MB, ลด ~15.3%), ขาขึ้น **206.54 MB** (เดิม 202.12 MB), รวมสองทิศทาง 429.53 MB (เดิม 465.32 MB). Feed ที่ไม่มี game state ใหม่เฉลี่ย **90.34 B/row** (เดิม 208.60, ลด ~56.7%). DB โต 31.29 MB, WAL ที่สร้าง 72.68 MB ไม่ใช่พื้นที่ WAL คงค้าง.
- ตัวเลขเทียบกับรอบก่อนเป็นการวัดแยก เวลาสุดท้ายของ PG รวมช่วงรอผลหลัง cutoff และแต่ละรอบจบ/เริ่มใหม่ไม่เท่ากัน (80 กับ 87); ไม่ใช่การแยกผลของ SQL อย่างเดียว. ไม่ใช้เปอร์เซ็นต์นี้รับรองบิล. PostgreSQL เป็นโปรโตคอลบน loopback ไม่รวม TLS/TCP overhead. ไม่อ้างความเท่ากันกับ A/B 45 s จาก [COMPACT_FEED_1K](COMPACT_FEED_1K_TH.md).

## ตัดช่วงนับ traffic ให้ชัดขึ้น

เพิ่มการเก็บ counter ฝั่งลูกทุก listener ที่เริ่ม/หยุดโยนงาน/หลังรอผล และใช้ timestamp monotonic ระบบเดียวกันเพื่อบันทึกความเหลื่อมของ IPC. ทดสอบเฉพาะตัววัด **100 คน / 15 s / 150 receipts** ผ่านและล้างครบ. ช่วงเล่นที่จับจริง 15,005.16 ms; ช่วงรอผลเพิ่ม 49.23 ms (PG down 18,780 bytes / up 17,613 bytes; WebSocket payload 11,748 bytes). ลูกจับ snapshot ที่ cutoff หลังคำขอ 0.508–1.260 ms. ใช้ตัววัดใหม่นี้ในรอบเปรียบเทียบครั้งถัดไป; ไม่ใช้ผล smoke มาแก้ย้อนหลังให้ 150 s.

[ผลดิบ 1K และ smoke](operator/compact-churn-1k/results.json) · [runner แยกช่วง](operator/compact-churn-1k/phased-ramp.cjs) และ [preload](operator/compact-churn-1k/phased-preload.cjs). 150 s ใช้ compact runtime จาก [COMPACT_FEED_1K](COMPACT_FEED_1K_TH.md) กับ egress harness และ compact preload, `LUCKY_LOCAL_STEADY_SECONDS=150 LUCKY_LOCAL_TICK_MS=2500`. Smoke ใช้ harness ในไฟล์ phased กับ `LUCKY_LOCAL_STEADY_SECONDS=15 LUCKY_LOCAL_RAMP_MAX=100` บน disposable cluster เท่านั้น.

## ก่อนขึ้น Railway

ทำ [ร่าง pilot Singapore 1,000 คน](RAILWAY_1K_PILOT_DRAFT_TH.md) แล้ว: private 5 listeners + 1 runner, 120 s steady, ไม่เกิน 15 นาทีรวมคิว/หยุด, เสนอเพดาน $0.15 แต่ **HOLD** จนมี hosted build ที่ปัก SHA และซ้อมตัวหยุด/ตัวนับ traffic แล้ว, ยืนยันขอบเขต/โควตา และรับอนุมัติรอบนี้ก่อนใช้เงินจริง. ไม่เปิด Railway ไม่เปลี่ยน Production/UI v12/ระบบเงินจริง; $0 เพิ่มและ P0–P6 คงเดิม.
