'use strict';
// Dedicated local fixture only. Counts committed INSERTs under one row lock
// inside the same transaction as the turn update, not an observer estimate.
function localCap(cap){
 if(!Number.isSafeInteger(cap)||cap<1||cap>18000)throw Error('bad fixture receipt cap');
 const install=`
CREATE TABLE lg_p5p_scope.receipt_budget (
 singleton boolean PRIMARY KEY CHECK (singleton),
 used int NOT NULL CHECK (used BETWEEN 0 AND ${cap})
);
REVOKE ALL ON lg_p5p_scope.receipt_budget FROM PUBLIC;
INSERT INTO lg_p5p_scope.receipt_budget VALUES(true,0);
CREATE FUNCTION lg_p5p_scope.count_committed_receipt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 UPDATE lg_p5p_scope.receipt_budget SET used=used+1 WHERE singleton AND used<${cap};
 IF NOT FOUND THEN RAISE EXCEPTION 'QA_RECEIPT_CAP' USING ERRCODE='P5115'; END IF;
 RETURN NULL;
END $body$;
REVOKE EXECUTE ON FUNCTION lg_p5p_scope.count_committed_receipt() FROM PUBLIC;
CREATE TRIGGER qa_receipt_cap AFTER INSERT ON lg_p5p_game.turn_receipts
 FOR EACH ROW EXECUTE FUNCTION lg_p5p_scope.count_committed_receipt();
`;
 const cleanup=`DROP TRIGGER qa_receipt_cap ON lg_p5p_game.turn_receipts;
DROP FUNCTION lg_p5p_scope.count_committed_receipt() RESTRICT;
DROP TABLE lg_p5p_scope.receipt_budget RESTRICT;
`;
 return {install,cleanup};
}
module.exports={localCap};
