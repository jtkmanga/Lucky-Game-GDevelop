# P5: เพดานผู้เล่นข้าม listener สำหรับรอบ 1,000 คน

**ออฟไลน์เท่านั้น:** รันแบบจำลองด้วยคลาสจองช่องจากรุ่นจริง `67f8d64c`. ไม่เปลี่ยนค่า Railway, Supabase, UI หรือเปอร์เซ็นต์ความพร้อมจริง. ใช้คู่กับ [งบการเชื่อมต่อฐานข้อมูล](./SESSION_POOL_BUDGET_1K_TH.md).

[คลาสจองช่อง](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/backend/railway/observer-slot-budget.cjs) นับ UID ที่ไม่ซ้ำและใช้ร่วมกันระหว่าง [ผู้เล่นที่รอเข้า FIFO](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/backend/railway/secure-server.cjs#L529-L550) กับผู้เล่นที่เกาะห้องซึ่งมีเจ้าของบน listener อื่น. เพดานอยู่ที่ 64 ต่อ listener ไม่ใช่ 64 ต่อห้อง. การจองซ้ำสำหรับ UID เดิมบน listener เดิมไม่นับเพิ่ม แต่จะคืนช่องเมื่อปล่อยครบทุกการจอง. ถ้าไม่เหลือช่อง ผู้รอยังไม่เข้าคิวฐานข้อมูล ณ เวลานั้น; ไม่ควรนับ socket ที่เปิดว่าเข้าห้องสำเร็จแล้ว

| แบบจำลอง 250 ห้อง / 4 listeners | ช่อง remote ที่ต้องใช้ | ผลของเพดาน 64 |
|---|---:|---|
| ทุกที่นั่งอยู่กับเจ้าของห้อง | 0 | รับผู้รอ 8 ต่อ listener และสมมติย้ายมา 12 UID บน listener เดียวได้ในโมเดล; ยังไม่ทดสอบ cold join หรือ socket cap |
| 2 local + 2 remote ต่อห้อง | 500 | จองได้ 256; อีก 244 ยังจองไม่ได้ |
| 3 local + 1 remote ต่อห้อง | 250 | ใช้ 62–63 ต่อ listener เหลือเพียง 1–2 |
| แบบ 3+1, เพิ่มผู้รอ 1 ต่อ listener และย้าย 12 UID ใหม่มาฝั่งเดียว | 250 ก่อนย้าย | ฝั่งที่มี 62 remote เดิมรับจาก 12 ได้ 1; อีก 11 ยังจองไม่ได้ |

แจกแจงครบทุกการจัดที่นั่งแบบสุ่มอิสระและโอกาสเท่ากัน และเลือกเจ้าของห้องที่มีที่นั่งอยู่ด้วยมากที่สุด: คาดว่ามี remote seats เฉลี่ย **468.75** ที่ 4 listeners และ **512** ที่ 5 listeners เทียบกับเพดานรวม **256/320** ตามลำดับ. เป็นแบบจำลองเชิงวางแผน ไม่ใช่การวัดวิธีจัดห้องหรือ routing จริง. [Railway ระบุ](https://docs.railway.com/deployments/scaling#load-balancing-between-replicas) ว่า public traffic กระจายแบบสุ่มระหว่าง replicas ภูมิภาคเดียวกัน; การปัก endpoint ให้ตัวจำลอง Private อยู่ห้องเดียวกันจึงไม่ใช่หลักฐานนับแทน public routing

**ก่อนเสนอรอบจริง:** ใช้ห้อง local เป็น baseline แยกจาก 2+2 และ reconnect ข้าม listener แบบกระจุก. เก็บยอดราย listener สำหรับ local/remote/queued/overlap และจำนวน admit ที่ยังไม่เข้าคิว, ห้องที่พร้อมครบสี่ที่นั่ง และเวลารอตั้งแต่ join จนพร้อม. เผื่อคิวเติมห้องและกรณี cancel ที่ยังถือช่องไว้; ไม่ใช้ค่า steady ตัดสิน cold join. ถ้าจำเป็นต้องเพิ่มเพดาน observer ให้ซ้อม feed, SQL checkout และ socket cap พร้อมกันก่อน ไม่แก้ cap อย่างเดียวและไม่อ้างพร้อม 1,000 หรือ 10,000 คนจากผลนี้

รันซ้ำแบบออฟไลน์: `node qa/p5-hosted-sustained-readiness/operator/observer-budget-model.cjs /path/to/private-sgsoak-dist/backend/railway/observer-slot-budget.cjs` โดยใช้ไฟล์จาก SHA ข้างต้น. ค่าใช้จ่ายโฮสต์ $0
