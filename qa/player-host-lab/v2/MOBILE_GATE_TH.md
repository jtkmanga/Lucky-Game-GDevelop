# Private mobile gate (not run)

**เหตุผล:** เวอร์ชันนี้ทดสอบ UDP ที่หน่วง/ตกแพ็กเก็ตและ ICE จริงใน werift; ไม่ได้ใช้สภาพวิทยุ, NAT, OS background throttling, Chrome Android หรือ Safari iOS. ไม่มีอุปกรณ์ต่อกับ workspace และไม่มี endpoint Hybrid ที่เผยแพร่. ไม่ใช้ UI หรือ OAuth เกมหลักแก้ขัด.

## Test matrix เมื่อมี private endpoint ที่คุมงบและอุปกรณ์ที่ได้รับอนุญาต
- Android Chrome + iOS Safari สองผู้ให้บริการมือถือ คนละเครือข่าย; เทียบ Wi-Fi ผสมมือถือ, ทดสอบ CGNAT, Wi-Fi↔4G/5G, UDP ถูกปิด (TURN TCP/TLS หรือ WSS), relay-only แบบลดการเผย IP และปิดจอ/ออกจากแอปกลางตา.
- ใช้ผู้เล่นสังเคราะห์/บัญชีทดสอบที่ได้รับอนุญาต. ห้าม log JWT, session tokens, candidates/ICE creds หรือหมายเลข IP; เก็บเฉพาะประเภท candidate และตัวนับไบต์ตามเวลา/จุดเชื่อม. ห้ามเปิด debug/driver/fixture endpoints บนอินเทอร์เน็ต.
- บันทึก matched full match และ resume, successful/total connection, refresh/rotation, migration time แยก lease/first playable/P2P restoration, p50/p95/p99 เวลาจนทุกที่นั่งได้รับผล, จำนวน fallback เฉพาะ peer, data channel bufferedAmount, bytes per turn แยก control/data/TURN upload/download. วัด idle อย่างน้อยหลายรอบ keepalive; เทียบ legacy compact WSS ใน workload เท่ากัน.
- เกณฑ์ correctness ต้องไม่มีคะแนนซ้ำ/สูญ/ข้ามกันระหว่างผู้เล่น, actor และ epoch ต้องตรง, กลับจาก airplane mode ไม่แย่ง Host, ต่ำกว่าสามคนหยุดรอและไม่อนุญาตให้ host เขียนคะแนน; VIP entitlement/revocation จริงทดสอบแยก. หากกลับ P2P ไม่ได้ให้บันทึกความล้มเหลวแยกจากความสำเร็จของ WSS fallback.
- ยังไม่เสนอใช้ Production: ต้องผ่าน durable settlement/retry ข้าม process, active-state crash recovery, bounded relay fallback, player-level quota, retention/idempotence, CPU/RAM/socket ที่ 10K และค่าใช้จ่ายรวมจาก meter ที่ได้รับอนุญาต. ค่าใช้จ่าย/สัดส่วน relay ต้องแยก peak จาก average; ไม่เริ่มทรัพยากรใหม่ด้วยวงเงินคนละขอบเขต.
