# AGENTS.md

## Objetivo do produto

`tokenusage` e um monorepo com dois produtos conectados ao mesmo backend:

1. `apps/web`: dashboard web para autenticacao, configuracao da conta e visualizacao de uso de tokens.
2. `apps/tui`: CLI/TUI que le arquivos locais de sessoes de ferramentas de IA, extrai metrics de usage e envia os dados para o backend.

O fluxo principal do produto e:

1. O usuario cria uma conta na dashboard.
2. A dashboard mostra o deployment URL do Convex e uma API key criada pelo proprio usuario.
3. O usuario configura a CLI com esses dois valores.
4. A CLI escaneia sessoes locais de ferramentas suportadas.
5. A CLI transforma os dados em eventos de usage normalizados.
6. A CLI envia esses eventos para o backend no Convex.
7. A dashboard consulta e agrega esses dados por data, app, sessao, modelo e tipo de token.

## Stack atual

- Dashboard: Clerk, Convex, TanStack Router, Tailwind CSS, shadcn/ui, React.
- CLI/TUI: Bun + `@opentui/core`.
- Backend: Convex.
- Monorepo: Turborepo.

Use as tecnologias ja presentes no repositorio. Nao introduza frameworks paralelos sem necessidade real.

## Mapa do repositorio

- `apps/web`: frontend web.
- `apps/tui`: CLI/TUI.
- `packages/backend/convex`: schema, queries, mutations e auth do Convex.
- `packages/ui`: componentes shadcn compartilhados.
- `packages/env`: parsing e tipagem de environment variables.

## Direcao de produto

### Dashboard

A dashboard deve permitir:

- login/logout com Clerk;
- onboarding inicial do usuario;
- visualizacao do `Convex deployment URL` que a CLI deve usar;
- criacao, listagem, rotacao e revogacao de API keys da CLI;
- filtros por periodo;
- filtros por app de origem;
- filtros por provider/modelo;
- listagem de sessoes ingeridas;
- graficos e tabelas com tokens de entrada, saida, cache, raciocinio e custo quando disponivel.

### CLI/TUI

A CLI deve:

- localizar sessoes suportadas em disco;
- parsear arquivos de diferentes ferramentas;
- normalizar usage para um formato unico;
- deduplicar sessoes/eventos enviados;
- persistir configuracao local do usuario;
- autenticar via `Convex deployment URL` + API key;
- enviar batches de usage com retry e mensagens claras de erro;
- funcionar bem sem UI grafica, com TUI opcional para status/configuracao.

## Ferramentas alvo para ingestao

Prioridade inicial:

1. Codex
2. Claude Code
3. OpenCode / OpenAI Codex CLI / ferramentas equivalentes do ecossistema OpenAI

Ao adicionar suporte para uma nova ferramenta:

- isole a leitura/parsing em um adaptador proprio;
- nao misture heuristicas de formatos diferentes no mesmo modulo;
- documente local dos arquivos lidos, formato esperado e limites conhecidos;
- mantenha um payload normalizado comum para o backend.

## Contrato entre CLI e backend

A CLI nao deve enviar dados crus arbitrarios. Ela deve enviar entidades normalizadas. Assuma estes conceitos:

- `sourceApp`: ferramenta de origem, ex. `codex`, `claude-code`, `opencode`.
- `sourceSessionId`: id original da sessao na ferramenta de origem.
- `sourcePath`: caminho local do arquivo lido quando for util para debug.
- `capturedAt`: timestamp da coleta.
- `sessionStartedAt` e `sessionEndedAt`: intervalo conhecido da sessao.
- `model`: nome do modelo quando existir.
- `provider`: ex. `openai`, `anthropic`.
- `inputTokens`
- `outputTokens`
- `cacheReadTokens`
- `cacheWriteTokens`
- `reasoningTokens`
- `totalTokens`
- `estimatedCostUsd`: opcional.
- `rawMetadata`: metadados minimamente necessarios para auditoria/debug.

Evite depender de um unico campo `totalTokens`. Preserve granularidade sempre que a origem fornecer.

## Modelo de dados esperado

Ao evoluir `packages/backend/convex/schema.ts`, priorize tabelas proximas destas responsabilidades:

- `users` ou metadata do usuario sincronizada com Clerk quando necessario;
- `apiKeys` para ingestao via CLI, sempre armazenando hash e nunca segredo em texto puro;
- `ingestionSources` para registrar instalacoes/dispositivos/clients quando fizer sentido;
- `usageSessions` para sessao normalizada;
- `usageEvents` quando a origem trouxer multiplos eventos por sessao;
- `ingestionRuns` ou equivalente para rastrear batches, falhas e deduplicacao.

Indices devem favorecer:

- consulta por `userId`;
- consulta por intervalo de datas;
- consulta por `sourceApp`;
- consulta por `model`;
- deduplicacao por `userId + sourceApp + sourceSessionId`.

## Regras de seguranca

- Nunca salvar API keys em texto puro no backend.
- Preferir hash + prefixo exibivel para identificacao.
- Nunca confiar no `userId` enviado pela CLI; derive a identidade a partir da API key.
- Validar todo payload com `zod` e/ou `convex/values`.
- Minimizar envio de conteudo sensivel da sessao. O foco e usage, nao prompts completos.
- Se for necessario guardar metadata bruta, remova ou masque segredos e PII sempre que possivel.

## Convencoes de implementacao

### Web

- Preserve TanStack Router file-based routing.
- Use `packages/ui` para componentes compartilhados antes de criar duplicatas locais.
- Paginas autenticadas devem depender do estado do Clerk e consultar dados via Convex.
- Evite acoplamento entre componentes visuais e logica de agregacao. Coloque agregacoes no backend quando fizer sentido.

### Backend

- Queries para leitura e agregacao.
- Mutations/actions para ingestao, geracao/rotacao de API key e operacoes com efeitos colaterais.
- Centralize normalizacao/validacao do payload de ingestao em modulos reutilizaveis.
- Mantenha funcoes pequenas e composicionais; schema e indices devem ser tratados como contrato de produto.

### CLI/TUI

- Separe claramente:
  - descoberta de arquivos;
  - parsing por fonte;
  - normalizacao;
  - armazenamento de configuracao;
  - transporte HTTP/Convex;
  - apresentacao TUI.
- A TUI nao deve conter a regra principal de negocio.
- O core da CLI deve poder rodar em modo nao interativo.
- Sempre que possivel, ofereca comandos previsiveis como `config`, `scan`, `send`, `status`.

## Prioridades para os proximos agentes

Quando for implementar, siga esta ordem:

1. Definir schema inicial do Convex para usuarios, API keys e usage.
2. Implementar fluxo de criacao e validacao de API keys.
3. Implementar endpoint/acao de ingestao autenticada por API key.
4. Criar contrato de payload compartilhado entre CLI e backend.
5. Implementar parser de uma fonte real primeiro, ponta a ponta.
6. Exibir os dados ingeridos na dashboard com filtros basicos.
7. Expandir suporte para novas fontes e visualizacoes.

Evite construir dashboards complexos antes de fechar o contrato de ingestao.

## Decisoes de UX

- A dashboard deve deixar explicito como conectar a CLI.
- O usuario precisa ver facilmente:
  - onde encontrar o deployment URL;
  - como gerar uma API key;
  - como configurar a CLI;
  - quando foi a ultima sincronizacao;
  - quais fontes estao enviando dados.
- A CLI deve falhar com mensagens acionaveis, nao silenciosas.

## O que evitar

- Nao criar uma arquitetura generica demais antes de suportar a primeira fonte real.
- Nao acoplar parsing de arquivos locais ao schema do Convex de forma irreversivel.
- Nao usar dados mockados como substituto permanente do fluxo real de ingestao.
- Nao armazenar segredos do usuario em texto puro.
- Nao espalhar tipos de payload em varios lugares divergentes.

## Definicao de pronto para features relevantes

Uma feature importante so deve ser considerada pronta quando tiver:

- tipagem consistente entre app/web, app/tui e backend quando aplicavel;
- validacao de input;
- tratamento de erro claro;
- caminho feliz testado manualmente;
- documentacao minima atualizada em `README.md` ou no proprio codigo.

## Instrucoes para futuros agentes

- Antes de editar, leia este arquivo e os `package.json` relevantes.
- Preserve o idioma do codigo e nomes tecnicos em ingles; documentacao pode ficar em portugues.
- Prefira mudancas incrementais e entregaveis ponta a ponta.
- Se precisar escolher entre abstrair e entregar o primeiro fluxo real, entregue o primeiro fluxo real.
