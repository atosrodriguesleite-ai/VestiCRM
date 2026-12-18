-- RN-118: PREÇO PRÓPRIO POR TAMANHO. A variação (cor × tamanho) pode ter um
-- varejo e um atacado próprios; nulo = segue o preço do modelo, como sempre.
-- Duas colunas nulas: nenhuma peça muda de preço com esta migração.
ALTER TABLE "ProductVariant" ADD COLUMN "retailPrice" DOUBLE PRECISION;
ALTER TABLE "ProductVariant" ADD COLUMN "wholesalePrice" DOUBLE PRECISION;
