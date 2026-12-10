"use client";

import { useEffect } from "react";

/**
 * ROLA ATÉ A ÂNCORA quando o endereço chegou com ela (`/pedidos/<id>#envio`,
 * o atalho da Separação, RN-115). O navegador e o Next só rolam sozinhos se
 * o bloco já está na página na hora — e a ficha do pedido chega depois do
 * esqueleto de carregamento: medido no celular, a tela abria no topo e o
 * bloco de Envio ficava 1.300 px abaixo, que é o atalho não servindo de nada.
 *
 * Tenta por um instante (o bloco pode estar escondido enquanto a tela troca)
 * e desiste calado. Só rola quem veio COM a âncora: abrir o pedido normal
 * não se mexe.
 */
export function RolarAteAqui({ id }: { id: string }) {
  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    let tentativas = 0;
    let relogio: ReturnType<typeof setTimeout>;
    const tentar = () => {
      const alvo = document.getElementById(id);
      // sem altura = ainda escondido (a tela anterior segue montada na troca)
      if (alvo && alvo.getBoundingClientRect().height > 0) {
        alvo.scrollIntoView({ block: "start" });
        return;
      }
      if (++tentativas < 10) relogio = setTimeout(tentar, 150);
    };
    tentar();
    return () => clearTimeout(relogio);
  }, [id]);
  return null;
}
