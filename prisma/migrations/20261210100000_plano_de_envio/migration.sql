-- RN-115: o PLANO DE ENVIO do pedido, decidido pela expedição na tela de
-- Separação: o dia em que o pacote deve sair (dia ao meio-dia UTC, RN-030) e
-- por qual transportadora. Duas colunas nulas: nada muda em pedido nenhum.
ALTER TABLE "Order" ADD COLUMN "previsaoEnvioEm" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "transportadoraPrevista" TEXT;
