-- RN-016: a compra da etiqueta de um pedido é UMA por vez. O carimbo é
-- tomado antes de falar com o Melhor Envio e solto quando a etiqueta fica
-- gravada; esquecido (função cortada), vence sozinho. Coluna nula: nada muda
-- em pedido nenhum.
ALTER TABLE "Order" ADD COLUMN "etiquetaCompraEm" TIMESTAMP(3);
