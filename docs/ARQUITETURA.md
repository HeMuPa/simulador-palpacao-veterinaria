# Arquitetura do código

Guia para entender e navegar no simulador: o que cada módulo faz, como os dados fluem a cada quadro e por que as principais decisões foram tomadas.

Para rodar, veja o [README](../README.md); para o que cada configuração do simulador faz, veja [CONFIGURACOES.md](CONFIGURACOES.md). Para a teoria por trás (equações do artigo aplicadas ao modelo do gato), veja [mass-spring-integration.md](../mass-spring-integration.md).

---

## 1. Visão geral

O código tem três camadas com dependências em um só sentido:

```mermaid
flowchart TB
    subgraph OFF["Offline (Node, roda uma vez)"]
        T["tools/prepare-assets.mjs"]
    end
    subgraph ASSETS["public/assets/"]
        GLB["cat.glb<br/>meshes de exibição"]
        PJ["physics.json<br/>grades de voxels"]
    end
    subgraph PHYS["src/physics/ — física pura (sem Babylon)"]
        SF["springForce.ts<br/>eq. 1"]
        GT["gridTopology.ts<br/>voxels → tetraedros"]
        SB["softBody.ts<br/>eq. 2 + forças"]
        EM["embedding.ts<br/>mesh ↔ física"]
        OR["organs.ts + params.ts<br/>rins e bexiga"]
    end
    subgraph APP["src/app/ — integração com Babylon"]
        DO["deformableOrgan.ts"]
        PA["palpation.ts"]
        CA["calibration.ts"]
        OG["organs.ts (visual)"]
    end
    subgraph UI["src/ui/ — interface"]
        SH["shell.ts"]
        PN["panel.ts"]
        PR["presets.ts"]
    end
    MAIN["src/main.ts<br/>monta tudo + laço de quadros"]

    T --> GLB & PJ
    SF --> SB
    GT --> SB & EM
    SB --> OR
    OR --> MAIN
    EM --> DO
    SB --> DO
    DO --> PA
    CA --> PN
    SH & PN & PR & DO & PA & OG & CA --> MAIN
    GLB & PJ -. "carregados em tempo de execução" .-> MAIN
```

**Regra principal:** `src/physics/` **nunca importa Babylon**. Isso permite testar a física no Node (Vitest), sem navegador, e trocar o motor gráfico no futuro sem reescrever o modelo.

---

## 2. Mapa de pastas

```
tools/
  prepare-assets.mjs       GLB do Sketchfab → cat.glb + physics.json (offline)
public/assets/
  cat.glb                  1 mesh por órgão, em metros (gerado)
  physics.json             grade de voxels de cada órgão deformável (gerado)
src/
  main.ts                  ponto de entrada: cena, carga, criação dos órgãos, laço de quadros
  styles.css               estilos da interface
  physics/                 FÍSICA PURA (TypeScript, testável no Node)
    springForce.ts         mola não linear bifásica (eq. 1 do artigo)
    params.ts              tipos e valores padrão dos parâmetros calibráveis
    gridTopology.ts        grade de voxels → nós, molas, tetraedros, superfície
    softBody.ts            corpo deformável: forças, integração, contato, pressão
    embedding.ts           liga vértices do mesh visível aos tetraedros
    organs.ts              fábrica de rins e bexiga (fixações, enchimento)
  app/                     INTEGRAÇÃO COM BABYLON
    organs.ts              grupos de visualização: nomes, cores, modo padrão
    deformableOrgan.ts     corpo de física + mesh: atualiza posições/normais/cores
    palpation.ts           dedo virtual: mouse → sonda → força
    calibration.ts         estado da calibração, localStorage, exportar/importar JSON
    handFraming.ts         enquadramento da mão na câmera (tela inicial)
  ui/                      INTERFACE (DOM puro)
    shell.ts               moldura: barra do topo, situação da mão, primeiros passos, Como usar, câmera
    panel.ts               gaveta de configurações: cenário, mão, exibição e Avançado (calibração)
    presets.ts             predefinições (Gato / Raio-X, bexiga), opções de exibição, preferências salvas
    tutorial.ts            tutorial guiado: passos, limiares, cartão
    illustrations.ts       animações SVG dos passos do tutorial
tests/                     Vitest
  springForce.test.ts      eq. 1: continuidade, ramos, monotonia
  physics.test.ts          malha, incorporação, estabilidade, rins e bexiga
  calibration.test.ts      imprime a tabela de forças (npm run calibrate)
  helpers.ts               carrega physics.json e simula uma palpação
docs/
  ARQUITETURA.md           este documento
referencias/               material de referência do projeto (ver referencias/README.md)
mass-spring-integration.md teoria: equações do artigo → modelo 3D (com diagramas)
execution-plan.md          plano de execução do projeto (fases)
```

---

## 3. Convenções que valem para todo o código

| Convenção | Valor | Onde importa |
|---|---|---|
| Unidades | **SI**: metros, newtons, pascais, segundos | Toda a física. A interface mostra mm, kPa e N, mas converte na borda |
| Referencial | **+X = caudal, +Y = dorsal, +Z = esquerda do gato** (destro) | GLB, física e cena são o mesmo referencial (`scene.useRightHandedSystem = true`) |
| Arrays | Posições em `Float64Array` com 3 valores por nó (`x[k*3+c]`) | Física. Evita objetos por nó (mais rápido, sem coleta de lixo) |
| Nomes de meshes | `kidney_right`, `kidney_left`, `bladder`, `skin`, `liver`… | Ligam o GLB à física e à interface |
| Idioma | Interface e comentários em português; identificadores em inglês | Todo o código |

---

## 4. Módulos em detalhe

### 4.1 `tools/prepare-assets.mjs`: do modelo bruto aos assets

Roda uma vez (`npm run assets`) e lê o GLB original em `referencias/`.

1. **Lê o GLB** e agrupa as primitivas **por material**. O GLB original tem 47 meshes sem nome, mas cada órgão tem um material próprio.
2. **Reorienta** (matriz raiz do Sketchfab), **centraliza** na pele e **converte mm → m**.
3. **Separa os rins:** os componentes conexos com volume positivo são as cascas externas; os de volume negativo, superfícies internas. Direito/esquerdo pelo eixo Z.
4. **Simplifica** cada órgão com meshoptimizer (188 mil triângulos no total) e calcula normais.
5. **Voxeliza** os órgãos deformáveis. Uma célula de 3,5 mm é ativa se seu centro está dentro da superfície, decidido por paridade de raios nos 3 eixos com voto da maioria. O voto tolera a abertura do colo da bexiga.
6. Grava `cat.glb` e `physics.json`. Este último leva, por órgão, a grade (`h`, `origin`, `dims`, células ativas), o volume e o colo da bexiga.

### 4.2 `src/physics/springForce.ts`: equação (1)

Duas funções puras:
- `springForce(Δl, l0, K1, K2, Δlc)`: força da mola bifásica (cúbica até a deformação crítica, linear depois, C¹-contínua).
- `springMaxSlope(...)`: maior inclinação da curva, usada para garantir estabilidade.

### 4.3 `src/physics/params.ts`: parâmetros calibráveis

- `TissueParams` (`k1`, `beta`, `epsC`, `damping`, `support`) e `BladderParams` (+ `fullness`, `pressure`, `maxUrineForce`, `urethraY`).
- `beta` é a não linearidade adimensional: K2 = β·K1/(Δlc·h)². Isso torna o controle independente do tamanho da grade.
- Valores padrão e constantes anatômicas: fração dorsal presa do rim e raio do colo da bexiga. `pressure` é a rigidez volumétrica da urina.

### 4.4 `src/physics/gridTopology.ts`: malha de física

`buildTopology(grid)` transforma a grade em `Topology`:

| Campo | Conteúdo |
|---|---|
| `rest` | posições de repouso dos nós (cantos das células ativas) |
| `springA/B` | molas = arestas únicas dos tetraedros |
| `tets` | 6 tetraedros por célula (Freudenthal), todos com volume positivo |
| `boundaryFaces` | faces externas, orientadas para fora |
| `cellCorners`, `cellToActive`, `nearestActive` | índices usados pela incorporação |

### 4.5 `src/physics/softBody.ts`: o corpo deformável

Classe `SoftBody`, o núcleo do simulador. Cada subpasso (`step()`):

```mermaid
flowchart LR
    Z["f ← 0"] --> S["Molas<br/>eq. 1"]
    S --> V["Volume por<br/>tetraedro"]
    V --> SU["Fixação<br/>(molas ao repouso)"]
    SU --> P["Pressão<br/>(só bexiga)"]
    P --> PR["Contato do dedo<br/>(faces da superfície)"]
    PR --> I["Integração eq. 2<br/>Euler semi-implícito"]
```

API usada pelo resto do código:

| Membro | Para quê |
|---|---|
| `advance(segundos)` | avança um quadro (vários subpassos de `DT = 1/2400 s`); dorme quando parado |
| `probe` | `{ active, center, radius }`: o dedo, escrito pela palpação |
| `reaction` | força total do tecido no dedo (N) |
| `setParams()` / `setUrine()` | aplicar calibração (recalcula massas e amortecimento; a força constante da urina não entra no mass scaling) |
| `surfaceDistance()` | distância até a superfície (alinha a profundidade 0 ao toque) |
| `nodeStrain()` | deformação por nó (mapa de cores) |
| `reset()`, `wake()` | volta ao repouso / reativa a simulação |

### 4.6 `src/physics/embedding.ts`: mesh visível ↔ física

`Embedding` guarda, para cada vértice do mesh visível, 4 nós e 4 pesos. A cada quadro, `apply(x)` calcula as posições deformadas e `interpolate(valores)` leva a deformação dos nós para os vértices. Na grade de Freudenthal, o tetraedro que contém um ponto sai direto da ordem das coordenadas fracionárias, sem busca.

### 4.7 `src/physics/organs.ts`: rins e bexiga

- `createKidney`: prende os 20% dorsais do rim.
- `createBladder`: prende os nós perto do colo e liga a pressão.
- `applyBladderParams`: o enchimento aplica uma fração da força máxima da urina, para fora, nas faces cujo Y de repouso está até o corte da uretra. A pressão da urina continua sendo a rigidez volumétrica em direção ao volume de repouso, sem escalar a malha. Nós acima do corte não recebem essa força nem essa pressão.

### 4.8 `src/app/deformableOrgan.ts`: física → Babylon

`DeformableOrgan` junta um `SoftBody`, um `Mesh` e um `Embedding`. Em `sync()`, só quando a física avançou ou algo mudou, ele:
- atualiza posições, normais e cores por vértice (cor do órgão → amarelo → vermelho conforme a deformação);
- atualiza a nuvem de pontos dos nós, se ligada.

### 4.9 `src/app/palpation.ts`: dedo virtual

```mermaid
stateDiagram-v2
    [*] --> Livre
    Livre --> Pressionando: clique num órgão - fixa ponto e normal, alinha com a superfície da física
    Pressionando --> Pressionando: arraste - profundidade alvo (velocidade limitada)
    Pressionando --> Soltando: soltar o mouse
    Soltando --> Livre: profundidade volta a 0
    Pressionando --> Livre: cancel() - parâmetros do órgão mudaram
```

- **Eventos do mouse:** usa `onPrePointerObservable` e marca `skipOnPointerObservable`, para a câmera não girar enquanto se palpa.
- `update(dt)` move o dedo antes da física; `afterPhysics(dt)` lê `reaction`, suaviza a força e registra a curva.

### 4.10 `src/app/calibration.ts` e `src/ui/`

- **`calibration.ts`:** objeto `Calibration` (rins, bexiga, dedo). Salva no `localStorage` (com try/catch) e exporta/importa JSON. `sanitize()` aceita arquivos incompletos.
- **`panel.ts`:** monta o painel em DOM puro. Os controles deslizantes são descritos por tabelas (`TISSUE_SLIDERS`, `BLADDER_SLIDERS`, `PROBE_SLIDERS`) e podem usar escala log. Mudanças chegam ao `main.ts` por callbacks.
- **`shell.ts`:** a moldura sempre visível (barra do topo, indicador da mão, Recentrar, primeiros passos, cartão Como usar, janela da câmera).
- **`presets.ts`:** predefinições de visualização e da bexiga, valores padrão das opções de exibição e as preferências da interface salvas no `localStorage`.
- **`tutorial.ts`:** o tutorial guiado. Cada passo é uma função pura de `TutorialInput` (mão, força, câmera, visão…) para progresso; o `main.ts` monta a entrada a cada quadro. Não há calibração de profundidade à parte: o Recentrar (e o Começar) é a calibração. Ele põe a bolinha encostada na pele (`HAND_REST_GAP = 0` no `main.ts`), e a profundidade é a aproximação da mão a partir dali, vezes `probe.gain` e `probe.depthGain`.
- **`app/handFraming.ts`:** mede a mão na tela inicial (`measureHand`): borda, dedos esticados (pela forma 3D), inclinação da palma (pelo encurtamento da largura e do comprimento na imagem em relação ao tamanho real), giro, distância (tamanho da palma corrigido da inclinação) e centro. `framingOf` escolhe a primeira coisa a corrigir. O `main.ts` usa a inclinação também durante o uso, para avisar no indicador da mão.
- O que cada controle faz para quem usa está em [CONFIGURACOES.md](CONFIGURACOES.md).

### 4.11 `src/main.ts`: montagem e laço de quadros

Cria motor, cena e câmera; carrega `cat.glb` e `physics.json`; cria materiais, corpos de física, `DeformableOrgan`s, `Palpation` e `Panel`; liga os callbacks. A cada quadro:

```mermaid
sequenceDiagram
    participant L as runRenderLoop
    participant P as Palpation
    participant B as SoftBody (×3)
    participant D as DeformableOrgan (×3)
    participant U as HUD / gráfico
    L->>P: update(dt) — posiciona o dedo
    loop cada órgão
        L->>B: advance(dt) — subpassos (0 se dormindo)
        L->>D: sync() — mesh segue a física
    end
    L->>P: afterPhysics(dt) — lê e suaviza a força
    L->>U: atualiza HUD, gráfico, estatísticas
    L->>L: scene.render()
```

---

## 5. Decisões de arquitetura

| # | Decisão | Por quê | Custo / alternativa |
|---|---|---|---|
| 1 | **Física separada do Babylon** | Testável no Node; o modelo é o entregável do projeto; trocar de motor não reescreve a física | Uma camada de "cola" (`DeformableOrgan`) |
| 2 | **Malha de física por voxels** (não pytetwild/gmsh) | Sem dependências externas, malhas uniformes, mesma divisão do cubo do artigo | Superfície "em degraus" de até meio voxel (compensada no contato) |
| 3 | **Duas malhas: exibição e física** | ~2 mil nós simulados em vez de ~100 mil vértices | Incorporação por pesos (barata, mas é aproximação) |
| 4 | **Euler semi-implícito + mass scaling** | Nenhum valor dos controles faz a simulação explodir; código simples | Resposta quase estática (sem inércia realista), adequada à palpação lenta |
| 5 | **Volume por tetraedro** (não está no artigo) | Sem ele, nós atravessam os tetraedros sob compressão e a força cai | Uma força a mais; a rigidez acompanha K1 |
| 6 | **Contato esfera × faces, unilateral** | Força suave e monotônica; o dedo não "puxa" o tecido do outro lado | Sem atrito: em superfícies muito inclinadas o tecido escorrega |
| 7 | **Bexiga como sólido com ganho por enchimento** | Fácil de calibrar; reproduz "mais firme quando cheia" | Não é uma parede oca com urina de verdade |
| 8 | **Órgãos independentes** | Simples e rápido; cada órgão é calibrado à parte | Sem contato entre órgãos (ver §7) |
| 9 | **Interface em DOM puro** (sem framework, sem Babylon GUI) | Leve, acessível, fácil de estilizar | Mais código manual no `panel.ts` |
| 10 | **Laço de quadros único, sem Web Worker** | Mais simples de depurar; a física cabe no orçamento de um quadro | Se ficar pesado, mover `advance()` para um Worker |

---

## 6. Onde mexer para…

| Quero… | Arquivo(s) |
|---|---|
| Mudar a rigidez padrão de um órgão | `src/physics/params.ts` (depois `npm run calibrate`) |
| Mudar a equação da mola | `src/physics/springForce.ts` + `tests/springForce.test.ts` |
| Mudar onde um órgão é preso | `src/physics/organs.ts` (`dorsalAnchors`, `pointAnchors`) |
| Mudar como o enchimento afeta a bexiga | `applyBladderParams` em `src/physics/organs.ts` e a força para fora com corte em Y em `src/physics/softBody.ts` |
| Trocar o integrador (ex.: Euler implícito, XPBD) | `step()` e `derive()` em `src/physics/softBody.ts` |
| Mudar a resolução da física | `GRID_SPACING` em `tools/prepare-assets.mjs` → `npm run assets` |
| Adicionar um órgão deformável | `tools/prepare-assets.mjs` (voxelizar) → `src/physics/organs.ts` (fábrica) → `src/app/organs.ts` (rótulo/cor) → `src/main.ts` (criar) |
| Adicionar um controle no painel | tabelas de sliders em `src/ui/panel.ts` + campo em `params.ts` |
| Mudar cores ou modo inicial de um órgão | `ORGAN_GROUPS` em `src/app/organs.ts` |
| Mudar o comportamento do mouse | `src/app/palpation.ts` (`MAX_SPEED`, `DRAG_PIXELS`) |
| Mudar o mapa de cores | `STRAIN_FULL_SCALE` e `sync()` em `src/app/deformableOrgan.ts` |

---

## 7. Limitações conhecidas e próximos passos naturais

- **Sem contato entre órgãos:** um órgão pressionado atravessa os vizinhos. Próximo passo: o mesmo contato de penalidade do dedo entre superfícies vizinhas.
- **A pele não tem física:** o dedo toca o órgão direto. Próximo passo: membrana massa-mola sobre o abdome (`mass-spring-integration.md` §13.5).
- **Sem intestinos e caixa torácica deformáveis:** estão só como contexto visual (e a caixa torácica nem existe no modelo).
- **Contato sem atrito:** em pressões muito oblíquas o tecido escorrega.
- **Bundle de ~6 MB:** o Babylon é importado inteiro (`@babylonjs/core`); dá para reduzir com imports por módulo.

---

## 8. Testes

| Arquivo | O que garante |
|---|---|
| `tests/springForce.test.ts` | eq. 1: zero no repouso, simetria, ramo cúbico, continuidade C¹, ramo linear, monotonia |
| `tests/physics.test.ts` | malha fechada; incorporação exata; rim parado sem carga; força cresce com a profundidade e com K1; sem explosão nos extremos; bexiga com repouso fixo, volume crescente sob a força da urina e sem força acima do corte; enchimento em tempo real estável |
| `tests/calibration.test.ts` | não falha: imprime a tabela força × profundidade (`npm run calibrate`) |

`tests/helpers.ts` simula uma palpação sem navegador: desce o dedo devagar (~20 mm/s) e mede a força de equilíbrio em cada profundidade. É a mesma lógica do app, só que sem mouse.
