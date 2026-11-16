# Palpação Felina: Rins e Bexiga

Simulador web de palpação dos rins e da bexiga de um gato, com deformação calculada por um modelo massa-mola não linear (Basafa, Sefati & Okamura, 2011). Roda no navegador (Babylon.js + TypeScript), sem precisar de placa de vídeo dedicada.

## Como rodar

```bash
npm install        # uma vez
npm run dev        # abre em http://localhost:5173
```

Outros comandos:

| Comando | O que faz |
|---|---|
| `npm run assets` | Regera `public/assets/` a partir do modelo do Sketchfab (só se o modelo mudar; veja abaixo) |
| `npm run assets:cat` | Regera o corpo do gato (`public/assets/cat-body.glb`), que encapa a pele; rode depois de `npm run assets` |
| `npm test` | Testes da equação da mola, da malha e da estabilidade da física |
| `npm run calibrate` | Mostra a tabela força × profundidade dos parâmetros padrão |
| `npm run build` | Gera o site estático em `dist/` (publicável em qualquer hospedagem estática) |

Os arquivos processados (`public/assets/cat.glb` e `physics.json`) já estão no repositório, então **não é preciso rodar `npm run assets` para usar o simulador**. Ele só serve para regerar os assets a partir do modelo original, que está em `referencias/normal_feline_anatomy_-_digestive_system.glb`.

O material de referência do projeto (artigo, apresentação, anotações e modelos 3D) está em [referencias/](referencias/README.md).

Para entender o código (módulos, fluxo de dados e decisões de arquitetura), veja [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Como usar

- **Palpar:** clique num rim ou na bexiga e arraste o mouse para baixo. Solte para retirar o dedo.
- **Girar a câmera:** arraste fora dos órgãos. **Zoom:** roda do mouse.
- **HUD (canto superior esquerdo):** órgão, força (N) e profundidade (mm).
- **Painel à direita:**
  - gráfico força × profundidade (atual e anterior);
  - calibração por órgão (Rins / Bexiga);
  - dedo virtual (raio e profundidade máxima);
  - visualização (opaco / translúcido / oculto por órgão, mapa de deformação, nós da física).

### Calibração

O controle principal é **Rigidez (K1)**: ele escala toda a resistência ao toque. Os demais refinam a forma da curva:

| Controle | Efeito |
|---|---|
| Rigidez (K1) | Resistência geral (o "quão duro") |
| Não linearidade | Quanto o tecido endurece conforme é deformado |
| Deformação crítica | A partir de onde a curva fica linear |
| Amortecimento | Rapidez para acomodar após o toque |
| Fixação | Quanto o órgão resiste a se deslocar inteiro |
| Enchimento (bexiga) | Vazia = pequena e flácida; cheia = maior e firme |
| Pressão da urina (bexiga) | Incompressibilidade da urina (mais efeito quando cheia) |

A calibração é salva automaticamente no navegador. Use **Exportar JSON** / **Importar JSON** para compartilhar um ajuste (por exemplo, o feito por um professor de veterinária) com o grupo.

Valores padrão (dedo de 6 mm, 8 mm de profundidade):

| Órgão | Força |
|---|---|
| Rim | ≈ 1,6 N |
| Bexiga vazia | ≈ 0,3 N |
| Bexiga padrão (70%) | ≈ 1,2 N |
| Bexiga cheia | ≈ 1,8 N |

O rim foi ajustado para a faixa da curva de rim do artigo (≈ 0,24 N a 8 mm com sonda de 1,9 mm), corrigida pela área de contato maior do dedo. A partir daí, o ajuste fino é por tato.

## Estrutura

```
tools/prepare-assets.mjs   GLB do Sketchfab (71 MB) → public/assets/cat.glb (4,5 MB) + physics.json
src/physics/               física pura em TypeScript (sem Babylon): testável no Node
  springForce.ts           eq. (1) do artigo: mola não linear bifásica
  gridTopology.ts          grade de voxels → nós, molas (arestas) e tetraedros
  softBody.ts              eq. (2): integração, contato do dedo, volume, pressão
  embedding.ts             liga o mesh visível aos tetraedros (pesos baricêntricos)
  organs.ts, params.ts     rins e bexiga: fixações e parâmetros padrão
src/app/                   integração com Babylon: órgãos, dedo virtual, calibração
src/ui/                    painel e gráfico
tests/                     testes (Vitest)
```

## Decisões de modelagem (e onde diferem do artigo)

- **Malha de física por voxels.** Cada órgão é preenchido por cubos de 3,5 mm, cada um dividido em 6 tetraedros (a mesma divisão do cubo do artigo). As molas são as arestas e seguem exatamente a eq. (1). Dispensa ferramentas externas de malha.
- **Malha visível incorporada à de física.** O mesh detalhado segue os tetraedros por pesos baricêntricos, então a física roda com ~2 mil nós.
- **Preservação de volume por tetraedro** (não está no artigo). Sem ela, os nós da superfície "atravessam" sob compressão e a força cai no meio da palpação. A rigidez volumétrica acompanha K1, então a calibração continua num só controle.
- **Estabilidade garantida.** A massa de cada nó é aumentada até o limite estável do passo de tempo (*mass scaling*). Assim nenhum valor dos controles faz a simulação explodir. A resposta fica quase estática, o que combina com a palpação lenta (o artigo não achou dependência da velocidade).
- **Contato do dedo.** É uma esfera contra as faces da superfície, com força de penalidade e contato unilateral. A profundidade zero é alinhada ao primeiro toque real.
- **Bexiga simplificada.** É um sólido cuja rigidez, fixação e volume crescem com o enchimento, mais um termo de pressão da urina. Não é uma parede oca: é mais fácil de calibrar e reproduz "mais resistente quando cheia".
- **Fixações.** O rim é preso no lado dorsal (20% superior). A bexiga é presa pelo colo, mais molas fracas de fixação nos dois órgãos.

## Créditos

- Modelo 3D: [Normal Feline Anatomy – Digestive System](https://sketchfab.com/3d-models/normal-feline-anatomy-digestive-system-ab92a2a9d9024447b0ed4c080ad17106), por Pixelbeaker, licença CC BY 4.0 (simplificado para este projeto).
- Cenário: consultório veterinário simples (mesa de inox com tapete, sala e armário), feito com primitivas do Babylon (`src/app/clinic.ts`).
- Gato: [3d modelling my cat: Fripouille](https://sketchfab.com/3d-models/3d-modelling-my-cat-fripouille-0ab14bf98e754f8d90fe1bf1c84ca66c), por guillaume bolis, licença CC BY 4.0 (realinhado, subdividido, tronco ajustado à pele do modelo de órgãos, olhos reposicionados). Só visual: acompanha a deformação da pele (`src/app/catBody.ts`).
- Modelo de tecido: E. Basafa, S. Sefati, A. M. Okamura, “Assessing the Quality of Force Feedback in Soft Tissue Simulation”, IEEE EMBS, 2011.
