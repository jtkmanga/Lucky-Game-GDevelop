# P5: Railway Singapore 100/25 60 นาที — ไม่ผ่าน

ทดสอบจริงบน Railway Singapore Private รุ่น [`61a8c1aa`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/61a8c1aa5c4583f338101ab11bd7a6a8b3e92078) ตามขอบเขตหนึ่งรอบ $0.50. เริ่ม 100 sockets / 25 ห้องสำเร็จ; heartbeat สุดท้าย 330.087 วินาที (5:30), 100 sockets, 23 ห้องในช่วงเปลี่ยนแมตช์, resume + skip ตามแผน 3/3. ตัวจำลองหยุดที่ 14:33:39 UTC ด้วยรหัสรวม `SGSOAK_PRIVATE_START_OR_RUN_REFUSED`; ไม่มีรายงานสุดท้ายหรือ latency percentile. ไม่ทราบจุดที่ล้มเหลวแน่ชัด จึงไม่สรุปว่าเป็นคอขวด CPU/DB หรือบั๊กเกม และไม่เรียกว่าผ่าน 60 นาที.

| Railway (จุดตัวอย่าง 60s) | CPU สูงสุด (vCPU) | RAM สูงสุด (GB) | Usage ต่อบริการ (USD) |
|---|---:|---:|---:|
| A | 0.0390 | 0.1129 | 0.0010 |
| B | 0.0212 | 0.0857 | 0.0011 |
| Runner | 0.0273 | 0.0673 | 0.0001 |

Dashboard รวม **$0.0022** เฉพาะสามบริการก่อนลบ, ไม่ใช่ invoice และไม่รวม Staging เดิม. นาที 5 ฐานข้อมูลเห็น 7 sessions (active 0, lock waits 0 ใน snapshot), 1,434 receipts. อ่านอิสระหลังหยุดได้ 1,589 receipts = 1,566 rolls + 23 timeouts = revision sum = receipt budget; 11 ห้องจบ / 11 awards ชนะ +10 รวม +110; สร้าง 34 ห้องรวมและมี 9 rematches ที่ persisted. 20 timeouts หลัง runner หยุดเป็น cleanup tail ไม่ใช่ planned reconnect. คะแนนกล่อง 9 events รวม +220 เป็นข้อสังเกต ไม่ใช่การตรวจรับกติกากล่อง.

External watcher ปรับเฉพาะ operator transport ให้ query เป็นชุดหนึ่งคำขอ/รอบหลังเห็น [API policy 1,000/h](https://docs.railway.com/integrations/api#rate-limits); ใช้กลไกตัดเดิม, ตัวตัดเวลาแยกยังทำงาน. Watcher หยุดเพราะ runner exit; ยืนยัน REMOVED 3/3 สองรอบ ภายใน ~9 นาที 5 วินาทีรวมจากก่อน deploy; ลบ QA environment และถอนโทเคนผ่าน Railway. Supabase Staging QA role NOLOGIN และ 0 sessions; ยังมี 5 schema + 2 role ชั่วคราว เนื่องจาก Supabase ต้องการการกดยืนยัน DROP แบบจำกัดชื่อและ RESTRICT. ไม่แตะ UI v12, Production หรือเงินจริง.

**ถัดไป:** เพิ่มรหัสสาเหตุแบบไม่เปิดเผยข้อมูลและ latency/coverage บางส่วนเมื่อ runner ล้ม แล้วจำลองเฉพาะกรณีจบเกมและจัดห้องใหม่ในเครื่อง. ไม่รัน Railway ซ้ำด้วยงบรอบเดิม. ความคืบหน้า P0–P6 ไม่เปลี่ยน; รวม 79.20% โค้ด / 87.35% ทดสอบ / 55.37% พร้อมเปิดจริง. 10K ยังไม่ทดสอบ.

[หลักฐานเชิงตัวเลขและเวลา](soak-hosted-run.json)
