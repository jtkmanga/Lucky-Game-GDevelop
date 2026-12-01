# Lucky Game Hybrid: Chromium 4 ที่นั่งกับตาเกมจริงทาง WSS

**ผ่าน 4 ที่นั่ง/4 ตา signed authority บน desktop แล็บ. WebRTC native ยังไม่ได้เส้นทาง.** ต่อจาก [V11 synthetic browser evidence](../v11/BROWSER_READINESS_TH.md) ด้วยการต่อเครื่องเก็บหลักฐานเข้ากับ room authority, rule logic และ receipt จริงของแล็บ ไม่ใช่ข้อความจำลองตั้งเวลา. แยก 4 browser contexts (วัตถุเก็บคุกกี้แยก); ไม่มี UI v12 หรือเกมสาธารณะใหม่. Rules SHA แบบ Git blob `e5436edac8fe597b726a166e7fcd08df09a73bd8`.

## ตรวจรับ
- รับ 4 ที่นั่งด้วย invitation ใช้ครั้งเดียวผูกกับคุกกี้ใน HTTPS/WSS และตรวจ Origin; ปฏิเสธ WebSocket ก่อนรับเชิญและการต่อซ้ำขณะ socket ของที่นั่งเดิมยังเปิด รวม 2 ครั้ง. หลังออกจาก socket ผู้เล่นกลับเข้าที่นั่งเดิมใช้ session เดิมพร้อม state ตรงกัน. ไม่มี token / IP / SDP ในหลักฐาน. เป็นการทดสอบการแยก seat ใน loopback ไม่ใช่ audit การรับเข้าของระบบพร้อมเปิด.
- ใช้กติกาฝั่ง authority จริง ทอย 4 ตา ตรวจลายเซ็น P-256 และ apply rules ใน Chromium ทุกที่นั่ง. ปิดเฉพาะคำตอบระดับแอปของ Host ไม่ปิด WebSocket; ได้ตาที่ค้างทาง WSS **2 ms** ก่อนเปลี่ยน Host และกลับเล่นตาใหม่พร้อมตรวจลายเซ็นได้ที่ **742.2 ms** จากนาฬิกาของ observer คนเดียว (แล็บ 1 ตัวอย่าง ไม่ใช่ percentile/ตัวเลขมือถือ). ตาที่กู้ใช้ compact 2 / snapshot 2. สุดท้าย revision 4 / epoch 2, Host ใหม่และสถานะทั้งสี่ตรงกับ authority; ไม่ถึงตาจบเกม จึงไม่ตีความเป็นผลตรวจคะแนนปลายเกม.
- Native Chromium พยายามเปิด DataChannel 3 คู่บนเครื่อง แต่ไม่มี ICE candidate ใดจากทั้งสี่ contexts ก่อนหมดเวลา. WSS จึงรับช่วงทั้งหมด. ผล WebRTC จริงแบบ werift ใน [V10](../v10/PRIVATE_PILOT_TH.md) ยังคงเดิม; **V11/V12 ไม่ได้ยืนยัน STUN, browser-to-browser direct หรือการใช้งานบนมือถือจริง.** ไม่ทดลองลดความปลอดภัยหรือใช้บริการภายนอกเพื่อฝืนสภาพแล็บนี้.
- ค่าใช้จ่ายใหม่ **$0**, ไม่เปลี่ยน Production/main/UI v12/แพ็กเกจ/เงินจริง. ต้นทุน 447 บาท/เดือนและ 10K/24h เป็นเป้าหมายเดิม ไม่ใช่ผลผ่าน.

## ไปต่อบนระบบจริง
ไม่จำเป็นต้องรัน socket/score tests เดิมซ้ำสำหรับข้อจำกัด ICE. เครื่องที่ต่อกับ Dot ยังไม่มีมือถือจริง, staging เดิมไม่ใช่ Hybrid ([ผลตรวจล่าสุด](../v11/BROWSER_READINESS_TH.md)). ตัวนี้ใช้ local TLS, CDP และ IPC ผู้ควบคุมในกระบวนการ; **ยังไม่ใช่ artifact ที่เปิดให้โทรศัพท์เล่นเองได้**. งานก่อนรอบมือถือคือทำทางส่งสัญญาณ offer/answer ที่จำกัดด้วย seat/epoch ใน Private QA, ผูกผู้ทดสอบจริงไม่เกิน 4 คนและตรวจทางเข้ากับ cutoff. หลังนั้นเลือกขอบเขต Railway Singapore แยกที่มีเพดานงบเฉพาะรอบและอุปกรณ์มือถือจริง; ไม่ถือเป้าหมายรายเดือนเป็นการอนุมัติ Deploy. ทดสอบอุปกรณ์จริงตาม [Private mobile matrix](../v10/PRIVATE_PILOT_TH.md) ไม่เปลี่ยนเกณฑ์เพียงเพื่อให้ lab ICE ผ่าน.

[หลักฐานดิบ](evidence.jsonl) · `bash run.sh` (กำหนด `LUCKY_CHROMIUM`, `LUCKY_RULES_PATH` และทางไป `ws`; ใช้ Node 24, Chromium headless และ openssl)
