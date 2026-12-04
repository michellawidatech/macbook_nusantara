-- Pagedangan (nusantara_pos_store2) began as a copy of Gading Serpong's
-- database. Owner, 2026-12-04: clear the copied CUSTOMERS and SUPPLIERS, and
-- the chatbot's conversations (Pagedangan has no chatbot). Products, settings,
-- payment methods, warehouses, QC phrases, grading and staff stay.
-- One transaction; refuses any other database. DELETE (not TRUNCATE) so a row
-- that is still referenced makes the whole thing fail instead of cascading.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('nusantara_pos_store2', 'nusantara_pos_dashboard') THEN
    RAISE EXCEPTION 'this is for Pagedangan''s database, not %', current_database();
  END IF;
END $$;

-- The chatbot's conversations, runs, reviews, knowledge and queued replies.
DELETE FROM "AgentEvaluation";
DELETE FROM "AgentCorrection";
DELETE FROM "AgentRunStep";
DELETE FROM "AgentRun";
DELETE FROM "AgentCache";
DELETE FROM "AgentKnowledge";
DELETE FROM "ChatReviewFlag";
DELETE FROM "ChatReviewThread";
DELETE FROM "ChatReviewRun";
DELETE FROM "ChatMemoryChunk";
DELETE FROM "ChatMedia";
DELETE FROM "ChatAction";
DELETE FROM "Outbox";
DELETE FROM "WaThreadMemory";
DELETE FROM "WaMessage";
DELETE FROM "WaRawEvent";
DELETE FROM "IgComment";
DELETE FROM "IgMedia";
DELETE FROM "IgRawEvent";
DELETE FROM "IgContact";
DELETE FROM "IgConnection";
DELETE FROM "IgSettings";
DELETE FROM "Persona";

-- Customers and everything hanging off them.
DELETE FROM "CustomerProfileFact";
DELETE FROM "CustomerProfile";
DELETE FROM "CustomerAddress";
DELETE FROM "StockWatch";
DELETE FROM "Customer";

-- Suppliers.
DELETE FROM "Supplier";

SELECT (SELECT count(*) FROM "Customer") AS customers,
       (SELECT count(*) FROM "Supplier") AS suppliers,
       (SELECT count(*) FROM "WaMessage") AS chat_messages,
       (SELECT count(*) FROM "Sku") AS variants_kept,
       (SELECT count(*) FROM "Staff") AS staff_kept;
COMMIT;
