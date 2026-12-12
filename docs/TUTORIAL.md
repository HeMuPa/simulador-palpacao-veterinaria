# Tutorial: Palpação Felina

Simulador de palpação dos rins e da bexiga de um gato. A webcam acompanha a sua mão, e a ponta do indicador vira o dedo virtual que toca o gato.

---

## 1. Como rodar no seu dispositivo

**Você precisa de:**

- um computador com webcam e mouse (não precisa de placa de vídeo dedicada);
- Node.js 22.12 ou mais recente, que já traz o npm.

**Na pasta do projeto:**

```bash
npm install    # só na primeira vez
npm run dev    # abre em http://localhost:5173
```

Abra **http://localhost:5173** no navegador e permita o uso da câmera quando ele pedir.

- **Câmera bloqueada:** clique no ícone de câmera na barra de endereço, permita o acesso e clique em **Tentar de novo**.
- **Câmera não inicia:** veja se outra aba ou outro programa está usando a câmera.
- **Arquivos do modelo:** os modelos 3D e o detector de mãos (`public/assets/`) já vêm no repositório; não é preciso rodar `npm run assets`. O único arquivo grande fora do git, `referencias/A04_digestive.obj`, não é usado pelo código.
- **Versão final:** `npm run build` gera o site estático em `dist/`, publicável em qualquer hospedagem estática; `npm run preview` serve essa versão localmente.

---

## 2. Como usar

**A ideia:** a bolinha laranja é o seu dedo. Mova a mão para os lados, para cima e para baixo para escolher onde tocar. **Aproxime a mão da câmera para apertar** e afaste para soltar. O simulador mede essa aproximação pelo tamanho da palma na imagem.

### Tela inicial

1. Mostre a mão aberta, com a palma de frente para a câmera, dentro da área marcada.
2. Acompanhe as checagens ao vivo: **mão aberta**, **palma de frente**, **dedos para cima** e **distância**.
3. Busque **Distância boa** no medidor (Longe · Distância boa · Perto). Não comece colado na câmera: apertar é aproximar a mão, e você precisa de espaço para isso.
4. Escolha um botão. A posição da mão nesse momento vira o **dedo encostado na pele** do gato: dali, aproxime a mão da câmera para apertar e afaste para soltar.
   - **Fazer o tutorial (2 min):** recomendado na primeira vez.
   - **Começar:** vai direto para o gato.
   - **Explorar sem a mão:** só para olhar o modelo.

### Tutorial guiado

Um cartão embaixo da tela ensina um passo por vez. Dá para **pular** um passo, voltar com **‹ Voltar**, clicar nas bolinhas para ir a um passo e **sair do tutorial** a qualquer momento.

1. **Mova o dedo:** leve a bolinha até os 3 alvos numerados.
2. **Encoste no gato:** com a mão parada, tecla **R** ou botão **Recentrar mão**. Essa posição passa a ser o dedo encostado na pele.
3. **Gire a vista:** arraste com o mouse; a roda dá zoom.
4. **Veja por dentro:** clique em **Raio-X**, no topo.
5. **Encontre um rim:** aproxime a mão da câmera para apertar; procure no alto do abdômen, perto da coluna, logo atrás das costelas.

No **Pronto!**, volte para a visão **Gato** e tente achar os rins sem ver por dentro.

### Durante o uso

- **Indicador da mão (canto inferior esquerdo):** verde quando vê a mão; amarelo piscando quando não há mão; laranja se a câmera estiver bloqueada (clique nele para abri-la). Se avisar **"Deixe a mão de frente para a câmera"**, a palma inclinou demais e a profundidade fica errada: endireite a mão.
- **Recentrar mão (R):** marca a posição atual da mão como o dedo encostado na pele. Use sempre que o dedo "fugir" ou você mudar de posição na cadeira.
- **Gato / Raio-X (no topo):** a tela não mostra o nome do órgão nem a força, porque a ideia é treinar o tato. Confira no Raio-X.
- **Ícone de câmera:** mostra a webcam e a mão detectada, útil quando a mão não é reconhecida.
- **?:** reabre as instruções e o tutorial.
- **Engrenagem:** configurações, em modo padrão e avançado. Ali ficam a bexiga **vazia, média ou cheia**, a **Pele quadriculada** (mostra o esticamento) e o **Consultório ao fundo** (desligado, o fundo fica escuro, bom para projetar em aula). Na seção **Mão** ficam a sensibilidade e a profundidade do aperto.

Cada opção está explicada em [`docs/CONFIGURACOES.md`](CONFIGURACOES.md). As configurações ficam salvas no navegador.

### Dicas

- Indicador esticado e mão perto do centro da imagem: na borda, o rastreamento falha.
- Se o dedo afundar demais ou de menos, ajuste **Profundidade do aperto** na engrenagem.
