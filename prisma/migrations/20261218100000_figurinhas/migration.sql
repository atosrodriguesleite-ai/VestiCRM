-- RN-119: as FIGURINHAS salvas da loja, para usar nas conversas da Central.
-- Tabela nova, nada muda em tabela nenhuma que já existe.
CREATE TABLE "Figurinha" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "dataUrl" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "animada" BOOLEAN NOT NULL DEFAULT false,
    "bytes" INTEGER NOT NULL,
    "criadaPorId" TEXT,
    "criadaPor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Figurinha_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Figurinha_companyId_hash_key" ON "Figurinha"("companyId", "hash");
CREATE INDEX "Figurinha_companyId_createdAt_idx" ON "Figurinha"("companyId", "createdAt");

ALTER TABLE "Figurinha" ADD CONSTRAINT "Figurinha_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
