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
| `npm run assets:hand` | Regenera `public/assets/hand.json` a partir de `referencias/human_hand_base_mesh.glb` |
| `npm test` | Testes da equação da mola, da malha e da estabilidade da física |
| `npm run calibrate` | Mostra a tabela força × profundidade dos parâmetros padrão |
| `npm run build` | Gera o site estático em `dist/` (publicável em qualquer hospedagem estática) |

Os arquivos processados (`public/assets/cat.glb` e `physics.json`) já estão no repositório, então **não é preciso rodar `npm run assets` para usar o simulador**. Ele só serve para regerar os assets a partir do modelo original, que está em `referencias/normal_feline_anatomy_-_digestive_system.glb`.

O material de referência do projeto (artigo, apresentação, anotações e modelos 3D) está em [referencias/](referencias/README.md).

Para entender o código (módulos, fluxo de dados e decisões de arquitetura), veja [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Como usar

1. Permita o uso da câmera e mostre a mão aberta, com a palma de frente para ela.
2. Encaixe a mão na área marcada da câmera e clique em **Fazer o tutorial** (2 min, ensina passo a passo) ou em **Começar**. A posição da mão nesse momento vira o dedo encostado na pele do gato; **Recentrar mão** ou a tecla **R** marcam uma nova posição. As instruções ficam no **?** do canto superior direito.
3. Aproxime a mão da tela para apertar e afaste para soltar.

- **Girar a câmera:** arraste na cena. **Zoom:** roda do mouse.
- **Barra do topo:** **Gato / Raio-X** mudam o que se vê; o ícone de câmera mostra a webcam; a engrenagem abre as configurações (cenário da bexiga, sensibilidade da mão, exibição e, recolhida em **Avançado**, a calibração do modelo).

Um passo a passo de uma página (como rodar e como usar) está em **[docs/TUTORIAL.md](docs/TUTORIAL.md)**. O que cada configuração faz, em linguagem de quem usa (com os valores padrão e a referência de calibração), está em **[docs/CONFIGURACOES.md](docs/CONFIGURACOES.md)**.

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
src/ui/                    moldura, gaveta de configurações e predefinições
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
- Mão: [Human Hand Base Mesh](https://sketchfab.com/3d-models/human-hand-base-mesh-eaaa6a35c6bb48bda6524de748695be4), por ferrumiron6, licença Sketchfab Standard (esqueleto e pesos de pele gerados por `tools/prepare-hand.mjs`).
- Gato: [3d modelling my cat: Fripouille](https://sketchfab.com/3d-models/3d-modelling-my-cat-fripouille-0ab14bf98e754f8d90fe1bf1c84ca66c), por guillaume bolis, licença CC BY 4.0 (realinhado, subdividido e ajustado ao modelo de órgãos por `tools/prepare-cat.mjs`).
- Modelo de tecido: E. Basafa, S. Sefati, A. M. Okamura, “Assessing the Quality of Force Feedback in Soft Tissue Simulation”, IEEE EMBS, 2011.
