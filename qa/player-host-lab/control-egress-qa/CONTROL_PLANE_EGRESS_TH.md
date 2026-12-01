# D16: งบ Supabase นอกเส้นทางเล่นเกม

**ยังยืนยัน Supabase Free 5 GB และงบ ฿1,000 ไม่ได้.** รวมผล [Batch ACK 0.867 GB/31 วัน](../group-commit-qa/GROUP_COMMIT_TH.md) กับข้อมูลวัดใหม่แล้ว พบว่าการเรียก Auth ซ้ำทุกแมตช์, refresh และการตรวจ VIP รายที่นั่งอาจใช้โควตามากกว่า ACK หลายเท่า. ผลด้านล่างใช้เฉพาะการทดสอบในเครื่องและความไวของโมเดล ไม่มีทราฟฟิก Supabase เพิ่ม.

## วัดจริงใน PostgreSQL ชั่วคราว

เรียก game store, lease adapter, Auth adapter และ room access จาก blob ที่ปักใน [source-lock](source-lock.json); Admin reader มาจาก candidate `d67141eed183829430f168bf4282998b20876abc` ไม่ใช่ route ที่เปิดอยู่. PG 17.12 ผ่านสิทธิ์ runtime ที่จำกัดและ reader แยก. ตัววัดนับ socket หลัง handshake ไม่รวม TLS/pooler; ใช้ข้อมูลจำลอง. **Auth ไม่มีการยิงเครือข่าย:** ใช้ JSON fixture สำหรับ `/auth/v1/user` จำนวน **958 B ต่อคำขอ** เพื่อวัดเส้นทางที่เรียก Auth หนึ่งครั้ง. ไม่ได้วัด Google redirect/PKCE, token exchange, refresh, headers, compression หรือบิลจริง. การยืนยันตัวตนใน fixture ไม่ได้พิสูจน์ OAuth หรือ JWT จริง.

| งาน | PG ขาลง / ครั้ง | ข้อสังเกต |
|---|---:|---|
| โปรไฟล์ที่มี / สร้างใหม่ | 170 / 176 B | จับ UID จาก Auth adapter ไม่ใช่ UID ที่ผู้เล่นส่ง |
| VIP ตรวจรายบัญชี | 203 B | active ผ่าน, revoked ถูกปฏิเสธ |
| VIP lock สองคน | 76 B | เฉพาะผล boolean จาก SQL candidate ไม่รวมธุรกรรมสร้างห้อง; คู่ถูกถอนสิทธิ์ไม่ผ่าน |
| คะแนนย้อนหลัง 20 แถว | 1,390 B | query จำลองแบบจำกัด UID/หน้า ไม่ใช่ route ที่เปิดจริง; คะแนนเขียนนับใน batch แล้ว |
| อันดับ Top 10 / 50 / 100 | 1,136 / 5,336 / 10,588 B | ผลจริงจาก query adapter; ค่าขึ้นกับชื่อ, คะแนนและจำนวนแถว |
| กลับห้องบน process เดิม | 0 B | ฝั่ง PG ใน fast path ที่วัด; ยังเรียก `/user` หนึ่งครั้ง, VIP มีค่าตรวจเพิ่มแยก |
| กลับห้องเมื่อ process ไม่มี state | 8,136 B | ค้น UID + claim lease + โหลดสถานะ; เป็น adapter เดิม ไม่ใช่ checkpoint แบบบีบอัดรุ่นใหม่ |
| Admin room counts อนุญาต / ปฏิเสธ | 388 / 73 B | 6 กลุ่ม; reader แยกสิทธิ์, ยังเรียก Auth; ไม่รวม Admin writes/audit |

ตรวจครบ **15 กรณี** รวมการปฏิเสธ VIP/Admin, การกลับห้องที่ไม่มี UID เจ้าของ, owner/epoch ตรงหลัง claim, ตรวจจำนวนแถวและคะแนนของ Free rank และนับการอ่านคะแนนแยกจากการ commit. ตัวเลขไม่ได้ครอบคลุม Admin writes, archive, startup, TLS หรือ traffic โปรเจกต์อื่น. [หลักฐานดิบ](results.json).

## แบบจำลอง 31 วัน / 10,000 CCU / VIP2 ครึ่งหนึ่ง

สมมติ 10 วินาทีต่อตา, 65 ตาต่อแมตช์, 7.44 ล้าน player-hours. **หากต้อง join ใหม่ทุกแมตช์** มี ~41.21 ล้าน seat joins; เรียก `/user` ทุกครั้งคิดด้วยตัวอย่าง JSON **39.48 GB** ก่อน Google/refresh. ตรวจ VIP รายที่นั่งทุกแมตช์อย่างเดียว **4.18 GB**; รวม ACK แล้วก็เกิน 5 GB ก่อนคิดงานอื่น (ยังไม่รวม lock คู่). นี่เป็นการคูณ workload กับพฤติกรรมของ source ที่วัด ไม่ใช่จำนวนคำขอ Production ที่ตรวจพบ.

| สมมติฐาน | ข้อมูลที่คำนวณ |
|---|---:|
| เรียก Auth และตรวจ VIP รายที่นั่งทุกแมตช์ พร้อมงานอื่นตามโมเดล | 54.99 GB |
| สมมติรวม rank ต่อโหมด 60 วินาที, แยก rematch ออกจาก Auth ซ้ำ, gateway `/user` 151,860 ครั้ง, refresh 250,000 ครั้ง | **3.69 GB** |
| เหมือนแถวก่อน แต่ active account refresh โดยเฉลี่ยทุกชั่วโมงที่ 2,500 B/ครั้ง | **21.67 GB** |

กรณี 3.69 GB สมมติ Google sign-in/แลก token 50,000 ครั้ง × 6,000 B (ไม่ได้วัด), reconnect/cold start 50,000 ครั้งที่ 8,136 B (นับรวมใน gateway 151,860), rank ทั้งสองโหมด refresh หนึ่งชุดทุก 60 วินาที, และยังเผื่อ VIP pair boolean ทุกคู่ (~0.783 GB). refresh 250,000 ครั้งเป็นขอบเป้าหมายตัวอย่าง ไม่ใช่พฤติกรรมจริงที่ทำได้แล้ว. ถ้า refresh ทุก player-hour จะเหลืองบแค่ ~**260 B/ครั้ง** ภายใต้สมมติฐานชุดเดียวกัน จึงต้องตรวจสภาพ session และ response จริงก่อนรับรอง. ที่ 50,000 MAU แต่ละบัญชีต้องเล่นเฉลี่ย **148.8 ชม./เดือน** จึงจะใช้ 10,000 CCU ตลอดเดือน; ถ้าเฉลี่ยต่ำกว่านั้นจะเกิน MAU ก่อนแม้ผ่าน egress. [Supabase pricing](https://supabase.com/pricing) · [โควตา uncached ระดับองค์กร](https://supabase.com/docs/guides/platform/manage-your-usage/egress).

ราคา ฿887–974 เดิมเป็นกรณีควบคุมเกม/ACK ที่ Supabase ยัง Free; ยังไม่ยืนยันค่าข้อมูลขาขึ้นและ CPU เพิ่มของ control plane, ภาษีจริง, storage, TLS หรือ provider meters. [โมเดลคำนวณซ้ำ](model.py) · [ตาราง](model.json).

**เดินหน้าต่อ:** ตรวจ OAuth/refresh ด้วย GoTrue ในเครื่องและวัดทุก HTTP hop; เทียบตรวจ token ด้วยกุญแจสาธารณะที่ cache ได้สำหรับ session game ตามชนิด signing key กับ `/user` ที่ตรวจผู้ใช้จริงสำหรับขั้นที่ต้องการความสด โดยคง expiry, ตรวจ claims และแนวทาง revoke. ไม่ยืดหรือข้ามการยืนยันเพื่อให้เลขผ่าน. วัด VIP แบบตรวจสิทธิ์ทั้งคู่และสร้างห้องในธุรกรรมเดียว, cache เฉพาะ standings ที่แชร์ข้ามผู้เล่น (ไม่ cache สิทธิ์ VIP/Admin แทน DB) และวัดคืนห้องแบบ compact เมื่อหลายห้องหลุดพร้อมกัน. [Supabase getClaims](https://supabase.com/docs/reference/javascript/auth-getclaims) · [Supabase getUser](https://supabase.com/docs/reference/javascript/auth-getuser). การตรวจจริงบน Supabase ยังพักจนยืนยัน headroom; ไม่ต้องให้เจ้าของทำอะไรตอนนี้.

วิธีรัน: ใช้ checkout ของ `1651194fccf5cbef6ad855e63a152156644ce859` สำหรับไฟล์ backend ที่วัด ยกเว้น Admin 2 ไฟล์จาก pin ข้างต้น. ตั้ง `LUCKY_SOURCE` เป็น absolute path ของสำเนา source ที่จัดเตรียมแล้ว, `NODE_PATH` ให้ใช้ pg ตาม runtime lock และ `PGBIN` PostgreSQL 17; `bash run.sh` ตรวจ hash ทุกไฟล์ก่อนรันและล้างฐานทดสอบหลังจบ. `python3 model.py` อ่านผล group commit เดิมและผลชุดนี้.

ค่าใช้จ่ายเพิ่ม $0; ไม่ใช้ Supabase/Railway, ไม่แตะ Production/UI v12/เงินจริง. P0–P6 (โค้ด/ทดสอบ/พร้อมจริง) P0 100/100/N/A, P1 90/95/80, P2 90/98/65, P3 88/98/46, P4 76/95/77, P5 99/99/30, P6 0/0/0; รวมคงเดิม 79.20/87.35/55.37%.
