-- The clinic's public Telegram channel (news, advice), printed with its QR code at the foot of the
-- visit paper so patients can join it. A public link only: no token, nothing about patients.
ALTER TABLE "Tenant" ADD COLUMN "telegramChannelUrl" TEXT;
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_telegramChannelUrl_chk" CHECK ("telegramChannelUrl" IS NULL OR ("telegramChannelUrl" ~ '^https://t\.me/[A-Za-z0-9_+/-]+$' AND length("telegramChannelUrl") <= 200));
GRANT UPDATE ("telegramChannelUrl") ON "Tenant" TO itopmed_app;
