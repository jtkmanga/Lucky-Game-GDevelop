# Lucky Game: ต้นทุน Railway Singapore และทางเข้าใกล้ 350 บาท/เดือน

## ผลที่วัดจริง: รุ่น 67f8d64c

แหล่งหลัก: [รายงาน 100 ผู้เล่น/60 นาที](SOAK_67F8D64C_60MIN_TH.md) และ [ผลดิบพร้อม meter](soak-67f8d64c-60m.json). รอบนี้เล่นครบ 60 นาทีใน 25 ห้อง (225 จบ/เริ่มใหม่) มีช่วงเตรียมและปิดงานนอก 60 นาที จึงไม่ถือยอด dashboard เป็นอัตราคงที่หรือใบแจ้งหนี้. Acceptance เรื่องล้าง catalog ตามเวลาเดิมไม่ผ่าน แม้เล่นครบและตรวจว่าล้างแล้วภายหลัง.

| เครื่อง | หน้าที่ | ยอด dashboard รอบนี้ | vCPU เฉลี่ย / สูงสุดรายนาที | RAM GB เฉลี่ย / สูงสุดรายนาที | TX / RX รวมตัวอย่าง GB* |
|---|---|---:|---:|---:|---:|
| A | เกม | $0.0107 | 0.0291 / 0.0369 | 0.0458 / 0.0550 | 0.1804 / 1.6213 |
| B | เกม | $0.0119 | 0.0306 / 0.0582 | 0.0451 / 0.0500 | 0.2031 / 0.9889 |
| runner | สร้างผู้เล่นจำลอง | $0.0008 | 0.0118 / 0.0201 | 0.0360 / 0.1108 | ~0.000058 / ~0.000058 |

**ค่าเครื่องเกม $0.0226 (96.6%)**, ตัวสร้างโหลด **$0.0008 (3.4%)**, รวม **$0.0234**. ไม่รวม runner ในค่าเปิดเกม. ค่า CPU/RAM เป็น 59 ตัวอย่าง 1 นาที ช่วง 01:34–02:32 UTC; peak แต่ละเครื่องไม่จำเป็นต้องเกิดพร้อมกัน. หากสมมติว่ายอดเกม $0.0226 เกิดซ้ำทุกชั่วโมง × 720h จะได้ **$16.27 ≈ 553 บาท/30 วัน** ไม่ใช่ราคาที่รับรองสำหรับระบบเปิดจริง.

\* ผลรวมค่าจุดของ NETWORK_TX/RX ที่ปักไว้ในหลักฐาน ไม่ใช่ breakdown ใบแจ้งหนี้. ถ้าเป็นยอดต่อ bucket 60s จะได้เกม TX ประมาณ **0.390 GB/h**. [Railway อธิบายว่า networking graph เป็น public traffic](https://docs.railway.com/deployments/serverless); artifact นี้ไม่แยก TX ไปผู้เล่นจาก TX ไป PostgreSQL และไม่คิด RX เป็น Railway egress. ทดสอบคูณอัตราสาธารณะกับค่าเฉลี่ยและ TX proxy ได้ประมาณ $0.0224/h ใกล้ dashboard $0.0226 แต่ไม่พิสูจน์การแตกบิล CPU/RAM/TX หรือเส้นทางผู้รับ.

**ภาระ DB ที่วัดจริง:** 17,292 rolls + 59 timeouts = 17,351 receipts/revisions (4.82 rolls/s ใน 60 นาที); 225 รางวัลผู้ชนะรวม 2,250 คะแนน. ไม่พบ probe error ในหลักฐาน. เกมมี workloads อื่น (อ่านสถานะ, จับคู่, lease, reconnect, probe, shutdown); receipt ไม่ใช่จำนวน queries. ไม่มีหลักฐาน DB CPU, RAM, pool duty cycle, storage/WAL รายชั่วโมง หรือ byte split ของรอบนี้. RX รวมของเกม (~2.61 GB ในจุดตัวอย่าง) ไม่ใช่หลักฐานว่า Supabase ส่งทั้งหมด.

## ประมาณการ: เครื่องเกมเปิด 24/7, 30 วัน

อัตราที่ตรวจจาก [Railway Pricing](https://docs.railway.com/pricing) และ [บิล Railway](https://docs.railway.com/pricing/understanding-your-bill): CPU $20/vCPU-month, RAM $10/GB-month, public egress $0.05/GB; ใช้สมมติฐาน Hobby ขั้นต่ำ $5 ที่หักเข้ากับ usage ไม่บวก $5 ซ้ำ. **ไม่ได้ตรวจหรือเปลี่ยนแผนบัญชี**. ใช้ **34 บาท/USD เป็นอัตราสมมติ** ไม่ใช่อัตราธนาคารหรือใบแจ้งหนี้. ไม่รวมภาษี, ค่าบัตร/FX, โดเมน, DB เสียเงิน, ดิสก์หรือ backup. GB ใช้ฐานสิบในแบบจำลอง; หน่วย meter จริงอาจต่าง.

- **100:** CPU/RAM เฉลี่ย A+B และ TX proxy จากรอบจริงเดิม. Supabase PG→เกมในตารางไม่ได้วัดที่ 100: ใช้สมมติฐานจาก 5K รุ่นใหม่แล้วปรับตาม 172.92 เทียบ ~180 rolls ต่อ player-hour. ไม่ใช้ TX เดิมบวกค่า WS/PG ใหม่ซ้ำ.
- **1K:** [ทดสอบในเครื่อง](TAIL_LATENCY_TH.md) variant concurrent, 45s, ~100 ตา/วินาที; listener avg ~0.548 cores, RSS ท้ายรอบ ~0.781 GB. **5K/10K:** [หลักฐานล่าสุด](QUEUE_REGISTRATION_TH.md) 45/50s, ~250 ตา/วินาทีรวม, ~0.747/0.957 cores, RSS ท้ายรอบ ~1.002/1.259 GB. ใช้ RSS เป็นกรอบ RAM สมมติค้างทั้งเดือน ไม่ใช่ RAM เฉลี่ย Railway. ไม่รวมตัวสร้างโหลดใน CPU.
- **เฉลี่ย 25% หรือ 10% ของ peak:** สมมติกิจกรรมต่อคนเท่าจุดอ้างอิงแต่ละขนาด. CPU active และ egress แปรตามสัดส่วน, บวก idle สมมติรวม 0.02 vCPU, RAM คงไว้ตลอด 720h, ไม่คิด idle egress เพราะยังไม่ได้วัด. ไม่สมมติว่าเครื่องหลับ. ที่ 1K/5K/10K ความถี่ต่างกัน (~360/180/90 opportunities ต่อ player-hour); 10K ไม่ได้พิสูจน์ 500 ตา/วินาที.
- **ทิศทางข้อมูล:** รุ่นใหม่คิด Railway public egress = WebSocket payload ไปผู้เล่น + bytes ที่ listener ส่ง PostgreSQL ผ่าน public endpoint; ไม่รวม private peer IPC และไม่นับ PostgreSQL→Railway เป็น Railway egress. [Private network Railway](https://docs.railway.com/networking/private-networking/how-it-works) ไม่ทำให้ Supabase ภายนอกเป็น private โดยอัตโนมัติ. ไม่รวม TLS/proxy/reconnection overhead จริง.

| Peak | เฉลี่ย | CPU $ | RAM $ | Railway egress GB / $ | Railway รวม $ / บาท | Supabase DB ขาลง GB (ประมาณ) |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 100 | 1.19 | 0.91 | 280.8 / 14.04 | 16.14 / 549 | 55.8 |
| 100 | 25 | 0.60 | 0.91 | 70.2 / 3.51 | 5.02 / 171 | 13.9 |
| 100 | 10 | 0.48 | 0.91 | 28.1 / 1.40 | 5.00 / 170 | 5.6 |
| 1,000 | 1,000 | 10.96 | 7.81 | 4,489.7 / 224.48 | 243.26 / 8,271 | 780.2 |
| 1,000 | 250 | 3.04 | 7.81 | 1,122.4 / 56.12 | 66.97 / 2,277 | 195.1 |
| 1,000 | 100 | 1.46 | 7.81 | 449.0 / 22.45 | 31.72 / 1,078 | 78.0 |
| 5,000 | 5,000 | 14.93 | 10.02 | 11,524.7 / 576.23 | 601.19 / 20,440 | 2,904.1 |
| 5,000 | 1,250 | 4.03 | 10.02 | 2,881.2 / 144.06 | 158.11 / 5,376 | 726.0 |
| 5,000 | 500 | 1.85 | 10.02 | 1,152.5 / 57.62 | 69.50 / 2,363 | 290.4 |
| 10,000 | 10,000 | 19.13 | 12.59 | 13,836.3 / 691.81 | 723.53 / 24,600 | 4,268.2 |
| 10,000 | 2,500 | 5.08 | 12.59 | 3,459.1 / 172.95 | 190.62 / 6,481 | 1,067.1 |
| 10,000 | 1,000 | 2.27 | 12.59 | 1,383.6 / 69.18 | 84.04 / 2,857 | 426.8 |

Supabase DB ขาลงเป็น quota แยก **ไม่รวมในราคา Railway**. [Supabase Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress) รวม PostgreSQL/Supavisor และ Free มี 5 GB uncached ต่อองค์กรต่อเดือน แยกจาก cached 5 GB; ไม่ใช่จ่ายเพิ่มบน Free ตามตาราง Pro. [หลักฐานโควตาเดิม](RAILWAY_1K_QUOTA_HOLD_TH.md) 8.676/5 GB เป็นทั้งองค์กร ไม่ใช่ Lucky Game ทั้งหมดและไม่ใช่ค่า ณ ตอนนี้; pilot ยัง HOLD. แม้จำลอง 100 peak/เฉลี่ย 25 ได้ Railway ~171 บาท แต่ DB ขาลง ~14 GB ยังเกิน Free. Pro Supabase [ราคาเริ่ม $25](https://supabase.com/pricing) ก็เกิน 350 บาทเองอยู่แล้วที่ FX สมมติ จึงไม่เสนออัปเกรด.

กรณี peak คงที่เต็มเดือน: จังหวะทอยประมาณ 12.45M / 259.2M / 648M / 648M ต่อ 30 วันตามลำดับ; เฉลี่ย 25% เหลือ ~3.11M / 64.8M / 162M / 162M. นี่ไม่ใช่ขนาด disk หรือจำนวน queries และไม่รวม timeout/queue/ledger/archive/reads. ต้องวัด retention, disk, peak และ idle แยก. หาก 10K เล่นถี่เท่า 5K ต่อคน (รวมราว 500 opportunities/s) ข้อมูลอาจเกือบสองเท่าถ้าสัดส่วนโตตาม activity; CPU, RAM, latency และความสามารถที่ 500/s ไม่ได้รับรอง.

หลักฐานเทียบตรงที่ 1K จาก [รอบ peer push](PEER_PUSH_EGRESS_TH.md): PostgreSQL ขาลง 38.51→13.34 MB (−65.4%) แต่ WebSocket ไปผู้เล่นไม่ได้ลดในสัดส่วนเดียวกัน. รักษาผลนี้เป็นหลักฐานการปรับ DB ในแล็บ ไม่เอา −65.4% ไปหักจากบิล 100 คนย้อนหลัง. รอบ latest 10K ในเครื่องเป็นเพียง 50s, p95 534ms ที่ 250 opportunities/s รวม.

## ทางเข้าใกล้ 350 บาท

1. **เริ่มวางกรอบ 100 peak แต่ออนไลน์เฉลี่ย 5–7 คน ไม่ใช่ 100 คนตลอดวัน.** ที่ workload นี้ ถ้าได้โควตา DB 5 GB เต็ม รองรับเฉลี่ย ~9; กัน 20% สำหรับ traffic อื่นเหลือแถว 7. ถ้าอยากเฉลี่ย 25 คนต้องลด DB ขาลงจากแบบจำลอง ~14 GB อีก **64%** เพื่อไม่เกิน 5 GB (หรือ ~71% เพื่อเป้า 4 GB). ตรวจ idle และ quota จริงก่อนทดลองโฮสต์. ไม่ได้เปิดใช้งานหรือปรับแผน.
2. **ลดข้อมูลสองขาแยกกัน:** ลดผล feed/watch ของ revision เดิมและข้อความตอบจาก offer/commit โดยคง actor, membership, epoch และ durable turn/score. ทดสอบบีบอัด WebSocket เฉพาะ state ใหญ่โดยไม่แก้ UI และคุม CPU/หน่วยความจำ/backpressure. ไม่เอาเปอร์เซ็นต์ลด peer IPC ไปอ้างลดบิล public.
3. **ไม่ใช้ runner ใน Production.** ให้บริการใน Railway environment เดียวใช้ private path เมื่อผ่านการทดสอบจริง. ค่อย right-size จากค่า idle + active จริง; ยังไม่นับว่าประหยัดจาก [Railway Serverless](https://docs.railway.com/deployments/serverless) เพราะระบบดู outbound และ socket/DB polling อาจทำให้ไม่หลับ. ไม่แตะ config live.
4. **วัดก่อนตัดสินใจ:** เก็บ per-service startup/steady/idle และ billed CPU/RAM/egress, DB bytes/writes/connections/disk ใน scope ที่อนุมัติเท่านั้น. ตัวคุม fixture เดิม 200k receipts ยังไม่พอ 1h ที่ 250/s (~900k ก่อน ramp/timeout). ไม่ขยาย scope เดิมย้อนหลังหรือเริ่ม pilot ก่อน quota/Fair Use ผ่าน.

### เริ่มทดสอบทางลด WebSocket แล้ว

[ผล loopback A/B](operator/cost-model/wire-probe.json): 64 สาย ส่ง state 6,400 เฟรมเท่ากัน และตรวจ bytes ที่ผู้รับตรงทุกเฟรม. Stateless permessage-deflate level 1 ลด server frame bytes **23.18 → 5.45 MB (−76.5%)**; p95 loopback **2.42 → 8.03 ms**, CPU process รวมส่ง/รับ/บีบอัด/คลาย **227 → 1,340 ms**. ไม่ใช่ 10K stress, ไม่ทดสอบ DB, ไม่ใช่ร้อยละลดบิล. ควรทดสอบ threshold/CPU/backpressure ต่อก่อนเปิด; overhead CPU อาจหักล้างผลประหยัด. ถ้าใช้ผลลดเดียวกันกับ payload ผู้เล่น 10K ได้ (ยังไม่พิสูจน์) โดย PG ขาขึ้นไม่ลด จะลดสองขารวมกันประมาณ **36%** ไม่ใช่ 76.5%. ไม่เปิด Production ไม่ใช้ quota เพิ่มและค่าใช้จ่ายเพิ่ม $0.

[สมมติฐานและข้อมูลจริง](operator/cost-model/inputs.json) · [ผลตัวเลขเต็ม](operator/cost-model/scenarios.json) · [คำนวณซ้ำ](operator/cost-model/project_cost.py).
