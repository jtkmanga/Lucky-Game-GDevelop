# Lucky Game: Browser QA และทางเข้ามือถือก่อน Railway

**ผลรอบนี้: ผ่าน local browser evidence 1/1 และ schema 6/6; hosted/มือถือจริงยัง HOLD.** ไม่รัน V10 WebRTC/เกมซ้ำ. [V10](../v10/PRIVATE_PILOT_TH.md) พิสูจน์ WebRTC + WSS ในแล็บ ส่วน V11 พิสูจน์ตัวเก็บหลักฐานและวิธีรับ WebSocket จากเบราว์เซอร์จริง.

## ทำและตรวจแล้ว
- รัน Chromium headless จริงใน process/โปรไฟล์ทิ้งได้ ผ่าน HTTPS/WSS ไปยัง loopback เท่านั้น. WebSocket ที่ยังไม่มี session ถูกปฏิเสธ 1 ครั้ง; หลังรับคุกกี้แบบ Secure/HttpOnly/SameSite=Strict จาก HTTPS จึงรับได้ 1 ครั้ง. Fixture ตรวจ Origin และผูกคุกกี้กับรอบเดียว. ไม่มีรหัส/คุกกี้ในผลหรือ GitHub; ใช้ค่า ephemeral.
- ตัวเก็บหลักฐานฝั่งเบราว์เซอร์ใช้ monotonic clock ของผู้สังเกตเพียงคนเดียว, ตรวจลายเซ็น ECDSA ด้วย WebCrypto, ไม่ส่งข้อมูลออกอัตโนมัติ. เก็บเวลารับ WSS/เปลี่ยน Host/เล่นต่อแยกกัน. [ผลดิบ](evidence.jsonl) ลำดับ 31 / 56.5 / 82.5 ms มาจาก fixture ที่จงใจปล่อยข้อความตามเวลา ไม่ใช่ความหน่วงของเกม, การตรวจ state สี่ที่นั่ง หรือ Railway. กำกับ `synthetic` + `desktop-fixture`. [Schema 6/6](schema.tap) กันการนับ desktop fixture เป็นมือถือจริง.
- การรับเข้าในชุดนี้เป็น **mechanism smoke** ที่รันเฉพาะเครื่อง. ไม่ใช่โค้ดอนุมัติผู้ใช้จริงหรือผลทดสอบการตั้งค่า Railway. Private QA ยังต้องเชื่อมกับเกม V10 และระบบรับผู้ทดสอบ 4 ที่นั่งจริง จึงจะนับเป็นการตรวจรับ.

## สถานะ Railway ที่ตรวจแบบอ่านอย่างเดียว (1 ธ.ค. 2026)
- `staging` ที่มีอยู่: `lucky-game-staging` online, 1/1 replicas, deployment เดิม `acdfb803`, มี Railway domain 1 รายการ. ไม่ถือว่าเป็น Hybrid V10 และไม่ใช้ endpoint นี้ทดสอบโดยเดา.
- `qa-stop-2585f7b4`: มีเพียง `qa-stop-probe` offline, ไม่มี deployment หรือ domain. ไม่ใช่ candidate มือถือ. ไม่พบงาน deploy ค้างทั้งสอง environment. ไม่มี environment ของมือถือที่เชื่อมอยู่; ไม่ได้ใช้ emulation แทนเครือข่ายมือถือ.
- [Railway Private Networking](https://docs.railway.com/networking/private-networking) ใช้เชื่อม service ภายใน environment; มือถือต้องมีเส้นทางเข้าแยก ถ้าจะเลือก [HTTPS ingress ของ Railway](https://docs.railway.com/networking/public-networking) ต้องขออนุมัติขอบเขตการเปิดปลายทางก่อนและคุมสิทธิ์ระดับแอป ไม่มี guest access. จะไม่สร้าง domain/บริการหรือแก้ staging เดิมจากการตรวจนี้.

## ปิดงานถัดไปก่อนขอการยืนยันเจ้าของ
รวม browser adapter ให้ใช้ revision/receipt จริงจาก candidate, จำกัดการรับเข้าที่ identity หรือ invitation ทดสอบ 4 ที่นั่ง พร้อมตรวจสิทธิ์ใหม่เมื่อ reconnect และลบ environment/การเข้าถึงเมื่อครบเวลา. Pin artifact และตรวจลำดับหยุดที่ไม่พึ่งมือถือ. เมื่อมี candidate, ค่าใช้จ่ายทดสอบขั้นต่ำพร้อม cap เฉพาะรอบ และเส้นทางอุปกรณ์ที่ยืนยันแล้ว จึงขอเฉพาะผู้ที่ต้องอนุมัติหรืออุปกรณ์มือถือจริงตาม [รายการกรณีตรวจรับ](../v10/PRIVATE_PILOT_TH.md). ยังไม่เหมาะที่จะให้เจ้าของลงชื่อเข้าใช้หรือเตรียมความช่วยเหลือก่อนมีปลายทางที่อนุมัติ.

**ค่าใช้จ่ายใหม่ $0**; ไม่ deploy, ไม่เปลี่ยนแพ็กเกจ, ไม่ใช้ Supabase เพิ่ม, ไม่แตะ UI v12/main/Production/เงินจริง. คงผลพร้อมเปิดจริงเดิม; ไม่ยืนยันเป้าหมาย 10K/24h หรือ 447 บาทต่อเดือน.

```sh
# ตั้ง LUCKY_CHROMIUM เป็น binary Chromium/headless shell ที่มีอยู่; ตั้ง LUCKY_WS_PATH ถ้าจำเป็น
bash run.sh
node --test ../v10/mobile-evidence.test.mjs
```
