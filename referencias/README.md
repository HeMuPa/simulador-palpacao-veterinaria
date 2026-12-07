# Referências do projeto

Material usado para definir e construir o simulador. Nada aqui é necessário para **rodar** o simulador: os assets processados já estão em `public/assets/`.

| Arquivo | O que é | Uso no projeto |
|---|---|---|
| `Apresentacao-1-Ap-It.pdf` | Primeira apresentação do grupo: problema, objetivo, público-alvo, requisitos e solução planejada | Escopo e requisitos (órgãos palpáveis, modos opaco/translúcido, feedback visual) |
| `Aplicações Interativas.pdf` | Anotações da reunião com a orientadora | Prioridades: deformação acima de interface; ordem bexiga → intestino → rins; "bexiga mais resistente quando cheia" |
| `links.pdf` | Links de referência | Livro de anatomia veterinária de Guelph ([abdômen](https://books.lib.uoguelph.ca/vetm3430/chapter/abdomen/)) e o modelo 3D no Sketchfab |
| `Assessing_the_quality_of_force_feedback_in_soft_tissue_simulation.pdf` | E. Basafa, S. Sefati, A. M. Okamura, *Assessing the Quality of Force Feedback in Soft Tissue Simulation*, IEEE EMBS 2011 | Modelo de tecido: mola não linear bifásica (eq. 1), equação de movimento (eq. 2), curva força × deslocamento do rim usada na calibração |
| `normal_feline_anatomy_-_digestive_system.glb` | Modelo 3D original, *Normal Feline Anatomy – Digestive System*, por Pixelbeaker (CC BY 4.0) | Entrada do `npm run assets`, que gera `public/assets/cat.glb` e `physics.json` |
| `human_hand_base_mesh.glb` | Malha da mão, *Human Hand Base Mesh*, por ferrumiron6 ([Sketchfab](https://sketchfab.com/3d-models/human-hand-base-mesh-eaaa6a35c6bb48bda6524de748695be4)), licença Sketchfab Standard | Entrada do `npm run assets:hand`, que gera `public/assets/hand.json` (pele das mãos) |
| `A04_digestive.obj` + `.mtl` | O mesmo modelo em formato OBJ | Não usado pelo código. **Não está no GitHub** (236 MB, acima do limite de 100 MB por arquivo) |

## Direitos e uso

- **O artigo** é material com direitos da IEEE, baixado pelo acesso institucional da USP. Ele está aqui porque o repositório é **privado**. Não torne o repositório público sem remover este PDF.
- **A apresentação e as anotações** contêm nomes e números USP do grupo. Pelo mesmo motivo, remova-as antes de qualquer publicação.
- **O modelo 3D** é CC BY 4.0. Pode ser redistribuído, desde que com crédito ao autor (o crédito também aparece no rodapé do simulador).
- **A malha da mão** tem licença Sketchfab Standard: pode ser usada no projeto, mas não redistribuída como arquivo. Ela e o `public/assets/hand.json` derivado dela estão aqui porque o repositório é **privado**; confira a licença antes de torná-lo público.

## Baixar o modelo de novo

Página do modelo: https://sketchfab.com/3d-models/normal-feline-anatomy-digestive-system-ab92a2a9d9024447b0ed4c080ad17106

Baixe no formato **glTF Binary (.glb)** e salve nesta pasta com o nome `normal_feline_anatomy_-_digestive_system.glb`. O OBJ só é necessário se alguém quiser o formato original; o código não o usa.
