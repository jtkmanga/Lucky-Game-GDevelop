-- Disposable QA only; add the queue generation to the test seat index.
ALTER TABLE qa_durable_match.seats ADD COLUMN generation uuid;
CREATE INDEX qa_durable_waiting_expiry ON qa_durable_match.waiting(expires_at);
