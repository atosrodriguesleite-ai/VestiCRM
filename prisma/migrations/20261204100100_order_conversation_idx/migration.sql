-- RN-114: apagar uma conversa faz o banco soltar o vínculo dos pedidos dela
-- ("conversationId" ON DELETE SET NULL). Sem índice, cada conversa apagada
-- varria a tabela de pedidos da PLATAFORMA inteira. UMA instrução por
-- arquivo: CONCURRENTLY não roda dentro de transação (CLAUDE.md, regra 2).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_conversationId_idx" ON "Order"("conversationId");
