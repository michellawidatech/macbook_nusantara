-- The nightly chatbot review: a report and its proposals (owner-approved,
-- docs/superpowers/specs, 2027-01-01). Additive only.
--
-- 1. "ReviewSeverity" gains GOOD (not used by any statement in this file: a
--    new enum value cannot be used in the transaction that adds it).
-- 2. "ChatReviewFlag" gains the checker's verdict. No GRANT: the agent holds
--    table-level UPDATE on it (20261118120000).
-- 3. "ChatReviewReport" / "ChatReviewItem" / "ChatReviewItemThread" — the
--    worker writes them as nusantara_agent; the app reads them and may only
--    decide an item.
-- 4. wa_thread_delete also removes a deleted conversation's item links.
--    Otherwise 20261118120000's function, unchanged.
-- 5. Grants:
--      the three tables   agent SELECT, INSERT, UPDATE · app SELECT ·
--                         app UPDATE("status", "decidedAt", "decidedById",
--                         "knowledgeId") on the items
--    DELETE and TRUNCATE for neither role.
--
-- The deploy's grant query (t|f|t|f|t) reads "Unit", "UnitEvent" and
-- "UnitNotePhoto" only and reads the same after this.

-- AlterEnum
ALTER TYPE "ReviewSeverity" ADD VALUE 'GOOD';

-- CreateEnum
CREATE TYPE "CheckVerdict" AS ENUM ('CONFIRMED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewItemKind" AS ENUM ('INSIGHT', 'GOOD', 'WRONG', 'PROPOSAL');

-- CreateEnum
CREATE TYPE "ProposalKind" AS ENUM ('KB', 'RULE', 'POS');

-- CreateEnum
CREATE TYPE "ReviewItemStatus" AS ENUM ('OPEN', 'APPLIED', 'REJECTED', 'DONE');

-- AlterTable
ALTER TABLE "ChatReviewFlag" ADD COLUMN     "checkedAt" TIMESTAMP(3),
ADD COLUMN     "checkVerdict" "CheckVerdict",
ADD COLUMN     "checkReason" TEXT;

-- CreateTable
CREATE TABLE "ChatReviewReport" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "insights" TEXT NOT NULL,
    "wentWell" TEXT NOT NULL,
    "wentWrong" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatReviewReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatReviewItem" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "kind" "ReviewItemKind" NOT NULL,
    "proposalKind" "ProposalKind",
    "text" TEXT NOT NULL,
    "question" TEXT,
    "answer" TEXT,
    "knowledgeId" TEXT,
    "status" "ReviewItemStatus" NOT NULL DEFAULT 'OPEN',
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "recurred" BOOLEAN,

    CONSTRAINT "ChatReviewItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatReviewItemThread" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "messageId" TEXT,

    CONSTRAINT "ChatReviewItemThread_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatReviewReport_runId_key" ON "ChatReviewReport"("runId");

-- CreateIndex
CREATE INDEX "ChatReviewItem_reportId_idx" ON "ChatReviewItem"("reportId");

-- CreateIndex
CREATE INDEX "ChatReviewItemThread_itemId_idx" ON "ChatReviewItemThread"("itemId");

-- CreateIndex
CREATE INDEX "ChatReviewItemThread_from_idx" ON "ChatReviewItemThread"("from");

-- CreateIndex
CREATE INDEX "ChatReviewItemThread_messageId_idx" ON "ChatReviewItemThread"("messageId");

-- AddForeignKey
ALTER TABLE "ChatReviewReport" ADD CONSTRAINT "ChatReviewReport_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ChatReviewRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReviewItem" ADD CONSTRAINT "ChatReviewItem_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ChatReviewReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReviewItem" ADD CONSTRAINT "ChatReviewItem_knowledgeId_fkey" FOREIGN KEY ("knowledgeId") REFERENCES "AgentKnowledge"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReviewItem" ADD CONSTRAINT "ChatReviewItem_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReviewItemThread" ADD CONSTRAINT "ChatReviewItemThread_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ChatReviewItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReviewItemThread" ADD CONSTRAINT "ChatReviewItemThread_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "WaMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 4. Deleting a conversation takes its item links.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION wa_thread_delete(p_from text, p_staff text, p_at timestamp)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  removed integer := 0;
  n integer;
  kept_runs text[];
  kept_msgs text[];
  doomed_msgs text[];
BEGIN
  IF p_from IS NULL OR p_from !~ '^([0-9]{6,20}|ig:[0-9]{5,32})$' THEN
    RAISE EXCEPTION 'wa_thread_delete: % is not a thread key', p_from;
  END IF;
  IF p_staff IS NULL OR p_at IS NULL THEN
    RAISE EXCEPTION 'wa_thread_delete: who and when are required';
  END IF;

  -- What the evaluations and corrections name stays: their runs, their
  -- messages, and the message each kept run names (AgentRun.messageId is
  -- RESTRICT, so a kept run pins its message).
  SELECT COALESCE(array_agg(DISTINCT e."runId"), '{}')
    INTO kept_runs
    FROM "AgentEvaluation" e
    JOIN "WaMessage" m ON m."id" = e."messageId"
   WHERE m."from" = p_from AND e."runId" IS NOT NULL;

  SELECT COALESCE(array_agg(DISTINCT k.id), '{}')
    INTO kept_msgs
    FROM (
      SELECT e."messageId" AS id
        FROM "AgentEvaluation" e
        JOIN "WaMessage" m ON m."id" = e."messageId"
       WHERE m."from" = p_from
      UNION
      SELECT c."messageId"
        FROM "AgentCorrection" c
        JOIN "WaMessage" m ON m."id" = c."messageId"
       WHERE m."from" = p_from
      UNION
      SELECT r."messageId"
        FROM "AgentRun" r
       WHERE r."id" = ANY (kept_runs) AND r."messageId" IS NOT NULL
    ) k;

  SELECT COALESCE(array_agg(m."id"), '{}')
    INTO doomed_msgs
    FROM "WaMessage" m
   WHERE m."from" = p_from AND NOT (m."id" = ANY (kept_msgs));

  -- Recall's copies of the words, whichever end names the thread.
  DELETE FROM "ChatMemoryChunk"
   WHERE "from" = p_from
      OR "fromMessageId" = ANY (doomed_msgs)
      OR "toMessageId" = ANY (doomed_msgs);
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "ChatAction"
   WHERE "from" = p_from OR "messageId" = ANY (doomed_msgs);
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "AgentRunStep"
   WHERE "runId" IN (
           SELECT r."id" FROM "AgentRun" r
            WHERE (r."from" = p_from OR r."messageId" = ANY (doomed_msgs))
              AND NOT (r."id" = ANY (kept_runs)));
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "AgentRun"
   WHERE ("from" = p_from OR "messageId" = ANY (doomed_msgs))
     AND NOT ("id" = ANY (kept_runs));
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- The chatbot audit's reading of this chat (20261118120000): its flags
  -- name messages (RESTRICT), so they go before the messages, then the
  -- thread rows they hang off.
  DELETE FROM "ChatReviewFlag"
   WHERE "messageId" = ANY (doomed_msgs)
      OR "threadId" IN (SELECT "id" FROM "ChatReviewThread" WHERE "from" = p_from);
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "ChatReviewThread" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- The nightly report's pointers to this chat (20270101120000): "messageId"
  -- is RESTRICT. The report and its items stay.
  DELETE FROM "ChatReviewItemThread" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- Before the messages: "coveredThroughId" points at one.
  DELETE FROM "WaThreadMemory" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "WaMessage" WHERE "id" = ANY (doomed_msgs);
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "Outbox" WHERE "payload"->>'to' = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- The pictures staff sent from their own device (20261027120000). After
  -- the Outbox rows that named them: nothing points at "ChatMedia" by a
  -- foreign key ("payload"."chatMediaId" is JSON), so the order is only
  -- tidiness — no queued send is left naming a picture that is gone.
  DELETE FROM "ChatMedia" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- "Tell me when it's in stock" (20261027150000): the thread's own wishes.
  -- Nothing points at "StockWatch", so the order is free.
  DELETE FROM "StockWatch" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "WaRawEvent"
   WHERE jsonb_path_exists("payload",
           '$.entry[*].changes[*].value.messages[*].from ? (@ == $f)',
           jsonb_build_object('f', p_from))
      OR jsonb_path_exists("payload",
           '$.entry[*].changes[*].value.contacts[*].wa_id ? (@ == $f)',
           jsonb_build_object('f', p_from))
      OR jsonb_path_exists("payload",
           '$.entry[*].changes[*].value.statuses[*].recipient_id ? (@ == $f)',
           jsonb_build_object('f', p_from));
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- An Instagram thread's DM envelopes (20261116120000): the ones it sent,
  -- and the echoes of what the shop sent it. Comments are not a thread's —
  -- they are public, on the shop's own posts, and stay on the Comments tab.
  IF p_from LIKE 'ig:%' THEN
    DELETE FROM "IgRawEvent"
     WHERE jsonb_path_exists("payload",
             '$.entry[*].messaging[*].sender.id ? (@ == $f)',
             jsonb_build_object('f', substr(p_from, 4)))
        OR jsonb_path_exists("payload",
             '$.entry[*].messaging[*].recipient.id ? (@ == $f)',
             jsonb_build_object('f', substr(p_from, 4)));
    GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;
  END IF;

  DELETE FROM "ReservationProposalItem"
   WHERE "proposalId" IN (SELECT "id" FROM "ReservationProposal" WHERE "from" = p_from);
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  DELETE FROM "ReservationProposal" WHERE "from" = p_from;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;

  -- What survives is hidden the way a clear hides: a kept row is closed (it
  -- was answered — that is what a rating is of) and the thread starts again
  -- after this instant.
  IF array_length(kept_msgs, 1) > 0 THEN
    UPDATE "WaMessage"
       SET "status" = CASE WHEN "status" IN ('BARU', 'PERLU_STAF')
                           THEN 'DIJAWAB_STAF'::"WaMsgStatus" ELSE "status" END,
           "answeredAt" = LEAST(COALESCE("answeredAt", p_at), p_at)
     WHERE "id" = ANY (kept_msgs);
    INSERT INTO "WaThreadMemory"
           ("id", "from", "summaryTurns", "clarifyCount", "updatedAt",
            "clearedAt", "clearedById")
    VALUES ('wtm_' || replace(gen_random_uuid()::text, '-', ''), p_from, 0, 0,
            p_at, p_at, p_staff);
  END IF;

  RETURN removed;
END
$fn$;


REVOKE ALL ON FUNCTION wa_thread_delete(text, text, timestamp) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wa_thread_delete(text, text, timestamp) TO nusantara_app;

-- ---------------------------------------------------------------------------
-- 5. Grants.
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON "ChatReviewReport", "ChatReviewItem", "ChatReviewItemThread" TO nusantara_agent;
GRANT SELECT ON "ChatReviewReport", "ChatReviewItem", "ChatReviewItemThread" TO nusantara_app;
GRANT UPDATE ("status", "decidedAt", "decidedById", "knowledgeId") ON "ChatReviewItem" TO nusantara_app;
REVOKE DELETE, TRUNCATE
  ON "ChatReviewReport", "ChatReviewItem", "ChatReviewItemThread"
  FROM nusantara_app, nusantara_agent;
GRANT SELECT ON "ChatReviewReport", "ChatReviewItem", "ChatReviewItemThread" TO nusantara_readonly;

DO $$
BEGIN
  IF has_table_privilege('nusantara_app', '"ChatReviewItem"', 'INSERT')
     OR has_table_privilege('nusantara_app', '"ChatReviewItem"', 'UPDATE')
     OR has_column_privilege('nusantara_app', '"ChatReviewItem"', 'text', 'UPDATE')
     OR has_table_privilege('nusantara_app', '"ChatReviewItem"', 'DELETE')
     OR has_table_privilege('nusantara_agent', '"ChatReviewItem"', 'DELETE') THEN
    RAISE EXCEPTION 'nightly review grants are wider than intended';
  END IF;
  IF NOT has_column_privilege('nusantara_app', '"ChatReviewItem"', 'status', 'UPDATE') THEN
    RAISE EXCEPTION 'nusantara_app must be able to decide a report item';
  END IF;
END
$$;
