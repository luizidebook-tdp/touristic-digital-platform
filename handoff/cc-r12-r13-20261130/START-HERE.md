# Morro Digital — transferência para Copilot

STATUS: ARQUIVO DE RECUPERAÇÃO; NÃO ADMITIDO; NÃO MESCLAR ESTA BRANCH. A reserva anterior foi retirada pela PR #153. Reconfirmar main e reservas LIVE antes de adquirir o escopo próprio.

Repositório: luizidebook-tdp/touristic-digital-platform. Agente existente: Morro Business Control Center CRM (.github/agents/business-control-center-crm.agent.md). Ler AGENTS.md, instruções Copilot e políticas executáveis LIVE. Node 22.x, pnpm 10.15.0, pnpm install --frozen-lockfile. Não depender do Termux no executor cloud; os snapshots .txt são dados históricos, não arquivos executáveis; verificar SHA256 no inventário e mapear ao caminho canônico após claim.

## Missão
Reaproveitar R12/R13 para concluir Control Center, Negócios e Afiliados. Não reimplementar o Mapa R7 já integrado. Usar sources/ como material histórico NÃO admitido, não como árvore pronta para copiar. Conferir inventory.json; não copiar diretórios integralmente. Comparar cada alteração com a base viva e ownership. Adquirir reserva própria para escopo sensível; ordinary PR apenas quando elegível. Não alterar main diretamente. Sem force-push, bypass, credenciais de produção ou operações irreversíveis.

## Ordem e critérios
1. Contratos: ticketing-context e affiliate-ci-context; preservar owner contextual, identidade de participante, destino, empresa e tenant; nenhuma busca global substitutiva. MySQL 8.4 isolado obrigatório para contratos afetados; evidência anterior de MySQL real NÃO aprovada.
2. Backend: cc-r13-adapter e cc-stock-full. Conciliar versões sobrepostas de portal-business-operations.mjs; preferir correção stock-full apenas após verificar diferenças e contratos. Preservar owner e estoque contextual, autorização no servidor, revogação e falhas 403/409/503.
3. UI: cc-return-full e cc-r13-frontend, mais R12 conforme escopo. Conciliar portal-admin-entry.js, preservar retorno à ficha, businessId, participante selecionado, Minha participação autenticada, destino, busca/filtro, responsividade, ações contextualizadas. Não sobrescrever alterações recentes do Mapa.
4. Validação: testes por impacto; ambiente local cloud comprovado, PREPARE quando necessário, commit, ADMISSION/CERTIFY exatos; revisão independente e checks remotos pertinentes. Limites oficiais 15 arquivos/800 linhas soft, 30/1500 hard na política observada; reconsultar LIVE. Teste de navegador e MySQL quando exigido. Evidência histórica só se identidade e dependências justificarem.
5. Entrega: agente de implementação para em REMOTE_PROVEN, não faz merge próprio. Integrador autorizado realiza gates, merge, readback, reconciliação e promoção imutável staging. Produção fora de escopo. Verificar jornadas Toca/Café 390x844 quando impacto exigir.

## Relatório obrigatório
ChangeSet, base, head, tree, caminhos, testes e resultados, evidências reutilizadas e invalidadas, findings, bloqueios, próxima autoridade. Não confundir implementação, integração e publicação. Não declarar conclusão sem prova.

## Evidências históricas (não equivalem a certificação integrada)
- Governança PR #152: 2261/2261, zero falhas/skips; PR #153: 466/466, zero falhas/skips; reservas e leases vazios na main observada.
- R12: 21/21 testes de owner; MySQL real bloqueado antes da conexão. Ticketing: 19/19 projeção contextual, typecheck aprovado. Adaptadores: 10/10; estoque: 19/19; retorno: 13/13; frontend: 12/12 e DOM 5/5. Teste de integração MySQL 8.4 corrigido com typecheck aprovado, execução real pendente.
- Evidências brutas e caminhos locais não publicados. Revalidar toda evidência invalidada pela integração.

O snapshot CSS R12 marcado como base64 deve ser decodificado antes de uso; o SHA256 do inventário refere-se aos bytes originais.
