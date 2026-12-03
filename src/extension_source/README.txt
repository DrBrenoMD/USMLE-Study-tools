===========================================================
ASSISTENTE Q-BANK, PACER & QBANKLY AUTOMATOR - VERSÃO 3.1
===========================================================

Novidades da Versão 3.1 (Controle Remoto Mobile via QR Code + TTS Bilíngue EN/PT-BR):
- 📱 Controle Remoto 100% pelo Celular (QR Code Sync em Tempo Real):
  - Clique no botão flutuante "📱" na lateral direita da página do Q-Bank (ou na aba "📱 Remoto & App" da extensão) para abrir o QR Code de pareamento instantâneo.
  - Escaneie com a câmera do celular para abrir o controlador remoto sincronizado ao vivo:
    * Visualize 100% da questão na tela do celular: Enunciado completo, imagens médicas com zoom, Alternativas A–F, Gabarito, Estatísticas (%), Explicação completa e Educational Objective / Bottom Line.
    * Marque alternativas (A–F), risque opções descartadas (✂️), confirme a resposta (Submit), avance/retroceda ou pule para qualquer questão (Q1..Q40).
    * Dispare Favoritar, +Fila de Sessão, Criar Flashcard, Criar Nota e controle o Question Pacer à distância.
    * Inclui "Modo Esteira / Gamepad" (botões gigantes táteis com vibração para usar caminhando ou no sofá) e "Auto-Podcast Hands-Free".
- 🌎 TTS Bilíngue (Original em Inglês EN-US + Tradução Instantânea para Português PT-BR):
  - Ouça o Enunciado, Alternativas, Explicação ou Educational Objective tanto no idioma original (🇺🇸 EN) quanto traduzido automaticamente para o Português (🇧🇷 PT-BR)!
  - Escolha onde o som deve sair: direto no Fone Bluetooth / Alto-falante do seu Celular ou no Computador (com destaque de palavras na tela).
  - Visualize o texto na tela do celular em Inglês, traduzido para Português ou no Modo Bilíngue Lado a Lado (EN + PT).

Novidades da Versão 3.0:
- ⚡ Captura Direta via API Oficial do Qbankly (JWT + Interceptação Fetch/XHR):
  - Captura automática do token Authorization: Bearer via chrome.webRequest e interceptador em world: "MAIN" (interceptor.js).
  - Suporte completo aos endpoints reais do Qbankly (/api/v2/history/{testId} e /questions/{questionId}/content).
  - Ordenação oficial das alternativas por answerid crescente (1=A, 2=B, 3=C, 4=D, 5=E, 6=F...) cruzando corrans ([CORRETA]) e selectedAnswerId ([SUA RESPOSTA]).

COMO ATUALIZAR UMA EXTENSÃO JÁ INSTALADA:
1. Baixe o novo arquivo .zip no site e extraia os arquivos substituindo os existentes na sua pasta da extensão.
2. Abra o navegador em chrome://extensions (ou edge://extensions).
3. No cartão da extensão, clique no ícone de "Recarregar" (🔄).
4. Volte para a aba do Qbankly (https://qbankly.app) e aperte F5.