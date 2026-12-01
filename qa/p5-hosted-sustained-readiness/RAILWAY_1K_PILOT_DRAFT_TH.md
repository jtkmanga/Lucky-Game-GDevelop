# ร่าง Railway Singapore pilot 1,000 คน (ยังไม่อนุมัติ / ไม่ deploy)

**เสนอหนึ่งรอบ ไม่ retry อัตโนมัติ:** private environment ใหม่ชั่วคราวในโปรเจกต์ทดสอบ, 5 game listeners + 1 runner, service ละ 1 replica, ไม่เปิด domain/TCP proxy/volume, ไม่แตะ Production และไม่เปลี่ยนแพ็กเกจ. ใช้ ticket สังเคราะห์และ Supabase Staging แยกผ่าน TLS/session pooler โหมดเดิม. ชุด local เป็นหลักฐานเท่านั้น **ยังไม่ใช่ hosted release**.

| รายการ | ขอบเขตร่าง |
|---|---|
| โหลด | 100 → 300 → 600 → 1,000 sockets, 250 Free4 ห้อง, cap 260 sockets/listener; runner กำหนดปลายทาง private และตรวจครบทุกขั้น |
| ช่วงวัด | 120 s ที่ 1,000 คน; 1 โอกาส/5 s/ห้อง = 6,000 โอกาส, ไม่ยิงซ้ำเพื่อกลบ error; วัดสำเร็จในหน้าต่างและผลหลัง cutoff แยก |
| ขอบ DB | 1,000 test UID; 250 active / 500 lifetime rooms / 12,000 receipts (รวมเผื่อ warmup และ shutdown); writer pool 2×5, ต้องยืนยัน effective pool มีอย่างน้อย 13 ช่องสำหรับ probe/health/reserve โดยไม่ปรับแพ็กเกจ |
| ความปลอดภัยเมื่อหยุด | software cutoff และตัวหยุดภายนอกอิสระ; ยุติเมื่อเกินงบ, ไม่ ready, ผลเกมผิด หรือ DB/traffic counter หาย; ไม่ restart; ยืนยัน REMOVED ทั้ง 6 และลบ scope เฉพาะรอบนี้ |
| เวลารวม | ภายใน 15 นาทีตั้งแต่ deployment แรกถูกสั่ง; เผื่ออย่างน้อย 2 นาทีท้ายให้หยุดและตรวจยืนยัน; ไม่เร่ง deploy ทับเพื่อกู้รอบที่ไม่พร้อม |
| สิ่งที่ยังไม่ทดสอบบน hosted | public load balancer, OAuth, 1h/6h/24h, fault/replacement รอบนี้, 5K/10K, ปริมาณใช้จริงหรือค่าใช้จ่ายต่อเดือน |

**เงื่อนไขก่อนตั้งค่า:** build hosted artifact ที่ปัก exact SHA และ branch HEAD, private DNS, writer scope, release binding และ predecessor ปิดครบ; ทั้ง 6 replicas จำกัด ≤1 vCPU และ ≤0.5 GB ต่อ replica, ตรวจฟังก์ชันหยุดและยืนยัน exact resources. ต้องมีวิธีหยุดจากการนับ traffic ตามขอบเขตใน test จริง (เสนอ alarm ต่ำกว่าเพดาน), ไม่พึ่งตัวเลข Dashboard ที่มาช้าหรือ preflight นี้ตัวเดียว. Railway hard limit ระดับ workspace มีผลทุก workload จึงไม่ตั้ง/ลดเพื่อ pilot นี้. อ้างอิง [Railway resource pricing](https://docs.railway.com/pricing/plans) และ [Railway cost controls](https://docs.railway.com/pricing/cost-control).

**แบบจำลอง (ไม่ใช่ใบแจ้งหนี้หรือเพดานที่ provider รับรอง):** 6 × 15 นาที × (1 vCPU × $0.000463 + 0.5 GB × $0.000231) = **$0.052065**; สมมติ Railway egress ไม่เกิน 0.75 GB × $0.05 = **$0.0375**; รวม **$0.089565** ก่อนค่าใช้จ่ายนอกแบบจำลอง. เสนอเพดาน **$0.15** เพื่อเผื่อความคลาด, ยังไม่ได้อนุมัติ. ถ้าตั้ง cap หรือวัด/หยุดตามขอบเขตไม่ได้ให้คง HOLD; อย่าใช้เงินที่เหลือของการทดสอบ 100 คนเป็นการอนุมัติ.

**Supabase preflight แบบอ่าน:** ยืนยันโควตา uncached เหลือ ≥1.0 GB, งบอ่านของรอบ ≤0.50 GB, headroom โควตาฐานองค์กร ≥125 MB (ไม่ได้อ่านจากขนาดฐานเดี่ยว), headroom ดิสก์จริง ≥600 MB รวม WAL, effective pool slots ≥13, ไม่สมัครหรือเปลี่ยนแพ็กเกจ. ตัวเลขเป็น headroom ที่เลือกสำหรับ pilot ไม่ใช่ quota ตามแพ็กเกจและยังไม่ได้วัดในบัญชีล่าสุด. ดู [Supabase compute/pool limits](https://supabase.com/docs/guides/platform/compute-and-disk), [database and disk size](https://supabase.com/docs/guides/platform/database-size), [uncached egress](https://supabase.com/docs/guides/storage/serving/bandwidth).

**เกณฑ์รอบแรก:** 1,000 sockets/250 ห้องคงอยู่ในช่วงวัด, สำเร็จภายในหน้าต่าง ≥98% ของ 6,000 โอกาสโดยไม่ลด denominator, 0 error/กลุ่มซ้ำ/connection หลุดโดยไม่วางแผน, p95 ส่งทอยถึงครบ 4 ≤1,000 ms, p99 ≤2,000 ms, จับคู่ receipt/revision, writer, egress, WAL และห้องจบจาก DB; รายงานข้อมูลขาดตามจริง. ถอด compute และล้าง catalog เป็นผลแยกกัน และหากการลบต้องใช้การ์ดให้เก็บผลเป็นค้างจนตรวจว่า 0/0/0. [ตัวประเมินขอบเขตออฟไลน์](operator/compact-churn-1k/pilot-plan.cjs) ผ่าน 4/4, ค่าเริ่มต้น `HOLD`, ต่อให้ใส่หลักฐานครบก็ไม่เรียก provider และไม่ bypass การยืนยันเจ้าของ.
