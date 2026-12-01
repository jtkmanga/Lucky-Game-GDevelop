# D16: ตัด Auth ซ้ำใน rematch โดยไม่ยืดอายุ token

**ผ่านในเครื่องเฉพาะเส้นทางเซสชันเกม; ยังไม่ผ่านงบ Supabase 5 GB ที่เป้าหมายเต็มเดือน.** เพิ่ม lab แยกจาก runtime เดิม: ตรวจลายเซ็น ES256 จริงจาก public key ของ issuer ที่ปักไว้, เก็บเฉพาะ UID/session/เวลาหมดอายุและรหัสกุญแจบน socket; rematch ใช้ข้อมูลที่ตรวจแล้ว ไม่รับ UID หรือ VIP/Admin จาก client metadata. ไม่ขยายอายุ token, ไม่ cache grant, ไม่แตะ UI v12, Batch ACK, score/PG tables หรือ Production.

## ผลทดสอบในเครื่อง

- WebSocket loopback **500/500 rematches** บน socket เดิมผ่านโดยเรียก `/user` **0 ครั้ง** (เทียบกับ 500 ครั้งถ้าผ่าน verifier เดิมทุก rematch). p95 ~0.35 ms เฉพาะ round trip บน loopback, ไม่ใช่ latency ของคิวหรือการเล่นบน Railway.
- Socket หมดอายุปฏิเสธ rematch; token ใหม่ต้องมีลายเซ็นถูกต้อง, UID และ session ID เดิม, เวลาออกและหมดอายุใหม่กว่า. Key cache ต่อ process รวม fetch ที่มาพร้อมกัน, จำกัดขนาด/TTL/การลองหา kid ใหม่, หลัง cache หมดและ JWKS ไม่ตอบจะปฏิเสธ. Key ที่ตรวจว่าถูกแทนที่ไม่ใช้กับ session เดิมต่อ.
- ทดสอบ unit **7/7**, รวม issuer/audience/role/lifetime/signature, ปฏิเสธ anonymous และอัลกอริทึมที่ไม่รองรับ. VIP เรียก callback สดทุกครั้ง (ผ่านหนึ่ง/ถูกถอนสิทธิ์หนึ่ง), Admin ถูกปฏิเสธใน API เกมนี้. นี่ยังไม่ใช่หลักฐาน VIP lock ในธุรกรรมจริงหรือ Admin endpoint ที่เปิดใช้; routes สิทธิ์สูงของเกมไม่ถูกแก้.
- ตัวควบคุม refresh ภายใน client เจ้าของหนึ่งตัว: ไม่เริ่มเมื่อยังไม่ใกล้หมดอายุหรือไม่ได้ใช้งาน; คำขอพร้อมกัน **24 → 1** และคราวหลังที่ยังถือค่า expiry เก่าไม่ยิงซ้ำ. ไม่ได้แทน Supabase SDK scheduler หรือพิสูจน์ข้ามแท็บ/อุปกรณ์. ยังไม่ลดความถี่ที่ผู้เล่น online ต่อเนื่องต้องได้ access token ใหม่.
- Peer reconnect ผ่าน socket ใหม่ต้องมี token ที่ตรวจได้ใหม่. การยืนยันลายเซ็นไม่พิสูจน์ว่าบัญชีไม่ได้ถูกถอนสิทธิ์เมื่อสักครู่: ต้องทดสอบช่องทางแจ้ง revoke ข้าม replica และยืนยันเงื่อนไขอายุ session ของระบบจริงก่อนใช้กับ production. ไม่ใช้การอ่าน JWT แทนการตรวจสิทธิ์ Admin/คะแนน/VIP. ไม่เปิด local verification สำหรับ HS256 โดยพลการ; หาก project ไม่ได้ใช้ ES256 ให้ใช้ทางเดิมจนมีหลักฐานและแผนย้าย. ดู [Supabase JWT](https://supabase.com/docs/guides/auth/jwts), [getClaims](https://supabase.com/docs/reference/javascript/auth-getclaims) และ [เรื่อง session](https://supabase.com/docs/guides/auth/sessions).

## ขนาด refresh: มีหลักฐาน HTTP ในเครื่อง แต่ยังไม่ใช่ Google/Supabase

ตัววัดสร้าง HTTP/1.1 จริงบน loopback, ลงลายเซ็น ES256 และตอบ JSON แบบ session fixture. วัดทั้ง headers และ body; ไม่รวม TLS/TCP หรือ redirects จาก Google. ไม่มี GoTrue จริงและไม่มีการส่ง token ออกไปยังบริการ. ตัวเลขขึ้นกับ metadata, headers, compression และรูปแบบที่ provider นับจริง.

| เส้นทาง HTTP จำลอง | ข้อมูลตอบขาลง |
|---|---:|
| JWKS กุญแจเดียว | 308 B / fetch |
| `/user` | 865 B |
| `token?grant_type=pkce` เฉพาะ response สุดท้าย | 1,843 B |
| token refresh แบบไม่บีบอัด / gzip | 1,843 / 1,143 B |

ใช้ 7.44M player-hours ต่อ 31 วันและเก็บสมมติฐาน non-refresh **3.068 GB** ของ [โมเดลก่อน](../control-egress-qa/CONTROL_PLANE_EGRESS_TH.md) ไว้เป็นการเผื่อ รวม Batch ACK 0.867 GB, rank, VIP, Admin, resume และ Auth ที่ยังจำเป็น. หากแต่ละ player-hour ยังต้อง refresh หนึ่งครั้ง จะเป็น **11.57 GB รวม** ในกรณี fixture gzip หรือ **16.78 GB** ไม่บีบอัด. ต่อให้ลด `/user` ตอน rematch เหลือศูนย์ ตัว refresh เองยังประมาณ **8.50–13.71 GB** ภายใต้เงื่อนไขนี้; ห้ามถือว่า gzip นี้ใช้จริงบน Supabase. ที่ 1,143 B ต่อครั้ง กรอบเดิมรับได้ ~1.69M refresh ต่อเดือนก่อนเกิน 5 GB; **ไม่ใช่คำแนะนำให้ยืด expiry**. คงข้อจำกัด MAU/พื้นที่เก็บและช่วงค่าใช้จ่ายเดิม ฿887–974 เฉพาะโมเดลเกม ยังไม่ยืนยัน all-in ฿1,000.

**งานถัดไป:** ตรวจ frontend ที่เรียก `getSession`/SDK refresh ตอน lobby, background, rematch และ reconnect จริง; วัดพร้อมกันหลายแท็บด้วย client เจ้าของ refresh หนึ่งตัว โดยไม่ปิดการ revoke และไม่เปลี่ยน TTL เพื่อผ่านตัวเลข. วัด GoTrue/SDK ที่รุ่นปักได้ในเครื่องก่อนเปรียบเทียบจริงเมื่อโควตาพร้อม. ถ้ายังไม่อยู่ในกรอบสำหรับ 24/7 ให้เปรียบเทียบ session สำหรับเกมที่ revoke ได้จากแหล่งยืนยัน, ขั้นตอน login แยกจาก gameplay และทางเลือก provider โดยคงสิทธิ์ Admin/VIP ที่ตรวจฐานจริง. ห้ามย้ายหรือเปิดใช้งานโดยพลการ.

รัน: Node 24 `node --test session.test.mjs`; `LUCKY_WS_MODULE=/absolute/path/to/locked/ws node probe.mjs` แล้วบันทึก output เป็น results.json; `python3 project.py` ใช้ model จากชุด control-plane ก่อนหน้า. ดู [ผลดิบ](results.json) และ [โมเดล](projection.json). ค่าใช้จ่ายเพิ่ม $0; ไม่ใช้ Supabase/Railway จริง, ไม่รับเงินจริง. P0–P6 โค้ด/ทดสอบ/พร้อมจริง P0 100/100/N/A, P1 90/95/80, P2 90/98/65, P3 88/98/46, P4 76/95/77, P5 99/99/30, P6 0/0/0; รวมคงเดิม 79.20/87.35/55.37%.
