-- RN-114: apagar uma mensagem faz o banco soltar quem RESPONDIA a ela
-- ("replyToId" ON DELETE SET NULL). Sem índice nessa coluna, cada mensagem
-- apagada varria a tabela de mensagens da PLATAFORMA inteira — medido com
-- 300 mil mensagens: um lote de 100 conversas levava 9 s; com o índice, ms.
-- UMA instrução por arquivo: CONCURRENTLY não roda dentro de transação
-- (CLAUDE.md, regra 2).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Message_replyToId_idx" ON "Message"("replyToId");
