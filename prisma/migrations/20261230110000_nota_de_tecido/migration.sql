-- RN-122 · Nota fiscal de tecido: a nota lançada (uma vez por loja) e a
-- memória do nome do tecido na nota do fornecedor.
CREATE TABLE "FabricInvoice" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "serie" TEXT,
    "supplierName" TEXT NOT NULL,
    "supplierCnpj" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "total" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FabricInvoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FabricInvoice_companyId_chave_key" ON "FabricInvoice"("companyId", "chave");
CREATE INDEX "FabricInvoice_companyId_createdAt_idx" ON "FabricInvoice"("companyId", "createdAt");

CREATE TABLE "FabricAlias" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "supplierCnpj" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "fabricId" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FabricAlias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FabricAlias_companyId_supplierCnpj_productCode_key" ON "FabricAlias"("companyId", "supplierCnpj", "productCode");
CREATE INDEX "FabricAlias_fabricId_idx" ON "FabricAlias"("fabricId");
ALTER TABLE "FabricAlias" ADD CONSTRAINT "FabricAlias_fabricId_fkey" FOREIGN KEY ("fabricId") REFERENCES "Fabric"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FabricRoll" ADD COLUMN "invoiceId" TEXT;
CREATE INDEX "FabricRoll_invoiceId_idx" ON "FabricRoll"("invoiceId");
ALTER TABLE "FabricRoll" ADD CONSTRAINT "FabricRoll_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FabricInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
