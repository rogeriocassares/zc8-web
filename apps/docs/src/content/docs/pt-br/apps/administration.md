---
title: Administração e operação
description: SRE, a Administração da organização (membros, times, apps, integrações e mais) e o console da plataforma.
---

## SRE

`/{org}/sre` (donos/admins). Uma página que diz o que está **no ar, fora, falhando ou esperando**, calculada a
partir do que o zc8 já registra:
- servidores de rede: sincronização da API, logins MQTT, se os uplinks chegam;
- gateways LoRaWAN;
- serviços de saída;
- agentes de TV;
- players do Quiosque;
- aeronaves;
- comandos pendentes;
- dispositivos que ficaram em silêncio.

Admins da plataforma também veem os serviços da plataforma (do Prometheus). Cada linha leva até onde se
resolve.

## A Administração da organização

`/{org}/admin`, para donos e admins.

| Aba | O que faz |
| --- | --- |
| **Membros** | Membros e convites. Um convite exige e-mail verificado. **Quem pode estar aqui:** quem entra automaticamente (qualquer pessoa dos domínios de e-mail verificados, ou só endereços listados) e quem está **bloqueado**. Uma pessoa bloqueada não pode ser convidada, entrar por domínio ou SSO, chegar por mapeamento de grupos nem ser cliente, e bloquear encerra na hora uma participação atual. Donos não podem ser bloqueados. |
| **Times** | Times, seus membros (líder ou membro) e suas **concessões** sobre apps (papel + escopo). Os **líderes** de um time também gerenciam as pessoas dele na página do time (`/{org}/{team}/apps` › Pessoas): adicionam membros da organização e removem membros. Tornar alguém líder continua aqui. Cada time é uma dobra: o nome, quantos apps e membros e os apps que tem; abra (ou *Expandir todos*) para editar concessões e pessoas. |
| **Organizações** | Plano Enterprise (D149): a **conta corporativa** a que esta organização pertence -- suas organizações e seus administradores, que administram todas elas. Um proprietário cria a conta aqui (esta organização vira a sede); os administradores da conta criam organizações nela (no plano Enterprise, com quem criou como proprietário), as renomeiam e adicionam ou removem administradores; os proprietários da conta também nomeiam proprietários e retiram uma organização da conta (ela continua, com suas pessoas e dados). Administradores da plataforma seguem gerindo todas as contas em /admin › Contas corporativas. |
| **Apps** | Apps instalados (do plano) e configurações dos apps, como "aberto à organização inteira". |
| **Integrações** | Sistemas externos com que o zc8 conversa (abaixo). |
| **Agentes** | Nosso software nos hosts da organização: agentes de TV, players de quiosque, PCs de laboratório (abaixo). |
| **Sites** | Plano Enterprise: as instalações próprias do zc8 da organização e as plataformas pares (abaixo). |
| **Domínios** | O domínio próprio da organização (marca própria). |
| **Desenvolvedores** | Construa sobre os dados da organização (D90): **chaves publicáveis** para apps no navegador (só leitura, dispositivos e origens escolhidos), **chaves secretas** para servidores (escopos read, stream, commands, lake, video), o download do template de app (ou `pnpm create zc8-app`) e exemplos para copiar (curl, Python + DuckDB, OpenCV por RTSP, o SDK). |
| **Site público** | O texto e os links das páginas iniciais da organização e dos times. |
| **Login e chaves** | Senha ligada/desligada, SSO (OIDC/SAML), entrada automática por domínio de e-mail. |
| **Clientes** | Enterprise: pessoas que usam só os apps abertos a clientes (na aba Apps, "Aberto a clientes"; recarga de veículos elétricos primeiro) e só com os próprios dados. Nunca veem os dispositivos, locais, pessoas ou dados ao vivo da organização, não entram em times e não ocupam vagas de membro (o plano tem um limite próprio de clientes). Um endereço do domínio de e-mail da própria organização não pode ser cliente; reivindicar um domínio depois encerra os clientes dele. |
| **Plano** | Plano, uso e limites; **pague pelo uso** (D91): dados lidos, downloads e minutos de vídeo do mês contra o plano, e quanto a organização permite gastar além dele (alertas em 80 % e 100 %). |

### Integrações

Os sistemas externos com que o zc8 conversa (D83). Cada grupo é independente, tem o seu próprio **Adicionar** e é
um item de acordeão que, fechado, ainda diz o que tem dentro (contagens, o que está online ou com erro). O estado
aberto/fechado fica guardado no seu navegador.

| Grupo | O que contém |
| --- | --- |
| **Servidores de rede** | **Conectar ChirpStack / Conectar ThingPark**, depois os **servidores LoRaWAN**, um item cada (nome, tipo, dispositivos, última sincronização ou erro). Aberto: sincronizar, testar (ThingPark), chave de API, eventos MQTT, login NATS MQTT do ThingPark, certificados do ChirpStack e o espelho. |
| **Armazenamento de dados** | Servidores **InfluxDB 3** (testar, bancos com classe, papel e retenção, o par `{classe}` + `audit_{classe}` num clique, excluir digitando o nome); **onde moram os dados** (classes × organização/times, D79); e os **serviços InfluxDB** que gravam e leem, cada um ligado a um servidor › banco. Um serviço de escrita tem o seu próprio **O que enviar**. |
| **Encaminhamento** | **Webhooks** (lotes JSON assinados) e **MQTT de saída**: configurar, ativo, trocar a identidade NATS, excluir, e **O que enviar**: a organização, um time, um grupo de dispositivos ou um dispositivo (também dados públicos de outras organizações), opcionalmente só alguns tipos de sensor. |
| **Exportações de dados** | Um arquivo **Parquet** diário com as leituras da organização no seu próprio bucket compatível com S3 (AWS S3, Google Cloud Storage, MinIO, Ceph): `{prefixo}/date=AAAA-MM-DD/readings.parquet`, para BigQuery, Snowflake, Databricks ou DuckDB (D91). Pausar, retomar, excluir; a chave secreta nunca é mostrada de novo. |
| **OpenProject** | **Uma ferramenta de planejamento onde as tarefas do zc8 são registradas** (URL + token de API; endereço opcional que as pessoas abrem). O zc8 envia cada mudança de seus projetos e tarefas; as mudanças do OpenProject voltam pelo webhook dele (uma URL gerada aqui, mostrada uma vez) e por uma leitura a cada 5 minutos. **Importar** traz os projetos e pacotes de trabalho existentes para o zc8 uma vez. Desconectar mantém as tarefas no zc8. |
| **Brokers MQTT** | **O broker MQTT da sua organização como entrada** (D112): dispositivos que já publicam lá -- um KS-3000 Wi-Fi em `device/{device id}/telemetry` -- chegam ao zc8 sem serem reconfigurados. Endereço, login opcional (a senha nunca é mostrada de novo), tópico com um nível `+` (o id do dispositivo no zc8); seu estado e a última mensagem. **Repassar comandos** (desligado por padrão) envia os comandos na fila dos medidores de volta por esse broker. |

Não existem mais "perfis de integração" separados: cada serviço carrega o seu próprio *o que enviar*. Os tipos
de serviço que nunca rodaram (entradas MQTT/HTTP/gRPC, push gRPC, ClickHouse) saíram; uma entrada volta como grupo
próprio quando for construída, como os servidores de rede. Segredos são só de escrita em todo lugar: a página só diz se
um está definido. Como funcionam a escrita e a leitura do InfluxDB: [InfluxDB: armazenamento, escrita e leitura](/docs/pt-br/engineering/influxdb/).

### Agentes

Nosso software rodando nos hosts da organização (D83), numa lista com tipo, estado, versão e último contato:
**agentes de TV** (junto às câmeras, gerenciados aqui: URLs, versões, hosts públicos, configurações do MediaMTX,
logs, atualização, reinício), **players de quiosque** (pareados e gerenciados no app Quiosques) e **PCs de
laboratório** (Locais). Um agente não é um dispositivo: um dispositivo produz dados sobre o mundo; um
agente trabalha para a plataforma e pode trazer dispositivos.

### Sites

No plano Enterprise (admins da plataforma sempre): instalações do zc8 que a organização roda nos próprios hosts (uma
VM ou um Pi), cada uma pelo seu agente do site `zc-agent` (D84). **Novo site** dá um código de uso único; o site se
cadastra com ele e guarda a própria chave. Por site:
- **estado:** online, último contato, versão, host, dados à espera de envio, contêineres, saúde;
- **atualizações:** aprove uma versão assinada; ela é aplicada na janela de manutenção do site, depois dos sites
  canário, e revertida pelo próprio site se ele não ficar saudável;
- **dispositivos e apps:** quais dispositivos e apps da organização o zc8 do próprio site tem;
- **comandos:** status, ressincronizar, logs, reiniciar um serviço, backup (ficam na fila enquanto o site está offline);
- **acesso no site:** digite o endereço do site (https; http só em rede privada) e as pessoas do site entram lá com a
  conta daqui e o seu papel nesta organização. Quem sai daqui sai de lá e tem a sessão encerrada. Qualquer outro acesso
  no site (o administrador de emergência) aparece no histórico do site; alerte com uma regra de Sites, "Acesso de
  emergência".

Uma **plataforma par** é outro zc8 que compartilha dados com esta organização (dados públicos, dispositivos
escolhidos ou tudo).

## Contas e planos

**Espaço ou organização.** Um inquilino Grátis ou Pro é um **espaço**: a sua casa, ou uma empresa com suas equipes. Um inquilino Education ou Enterprise é uma **organização**: uma instituição com domínio de e-mail e entrada próprios. Os dois funcionam do mesmo jeito; dentro de um espaço as telas dizem "espaço".

Qualquer pessoa cria uma conta em `/signup` e escolhe ali um plano. A conta e o plano seguem juntos, por e-mail ou com **Continuar com Google**:
- **Grátis:** o espaço próprio da pessoa fica pronto assim que o e-mail é confirmado. Cada pessoa pode ter um.
- **Pro** (quando a plataforma vende por cartão): depois de confirmar, o `/start` pede o nome da organização. A organização é criada no Grátis e a aba **Plano** abre para pagar. Até o pagamento ela funciona como Grátis.
- **Education, Enterprise**, e o Pro quando não é vendido por cartão: o `/start` mostra a solicitação de organização com esse plano, e um admin da plataforma aprova.

Quem entra numa organização existente (por convite ou pela entrada da sua instituição) não ganha um espaço próprio. O `/start` oferece **Criar meu espaço** se a pessoa quiser.

**O domínio de e-mail de uma organização.** Organizações Education e Enterprise sempre têm um: o do endereço de quem as pediu (`alguem@exemplo.edu` → `exemplo.edu`), gravado quando um admin da plataforma aprova a solicitação, ou adicionado em /admin › Organizações. Provedores públicos de e-mail (gmail.com, outlook.com…) nunca podem ser um. Um domínio, e todos os domínios abaixo dele, pertencem a uma só organização.
- Desde a aprovação, ninguém mais com um endereço do domínio pode criar um espaço ou uma organização. O `/signup` e o `/start` dizem de quem é o domínio, e a conta aguarda um convite. A única exceção: cada pessoa pode pedir o próprio **espaço pessoal Grátis** no `/start` (para testar os próprios dispositivos), a menos que a organização desligue isso na seção Domínio de e-mail.
- Depois que o domínio é verificado no DNS, as pessoas dele **entram na organização automaticamente** ao fazer login com um endereço confirmado. Os admins da organização publicam o registro TXT mostrado em **Administração › Login e chaves › Domínio de e-mail** e clicam em Verificar. As pessoas entram como *membro sem equipe* (ou *leitor*, como a organização escolher), e os admins dão a elas equipes e aplicativos. Quem um admin remove não é adicionado de novo.

O Google só cria uma conta a partir do `/signup`. Na página de entrada, um endereço Google sem conta é levado ao `/signup`.

## Console da plataforma

`/admin`, para admins da plataforma:
- **Organizações:** todos os inquilinos, criar um, mudar planos. O dono é a pessoa indicada: entra na hora se tem uma conta com e-mail confirmado, senão é convidada. O admin da plataforma que cria não vira membro. **Definir dono** dá um dono a uma organização que não tem;
- **Pedidos:** pedidos de novas organizações (de `/start`);
- **Planos:** o que cada plano permite e inclui: todos os limites (equipes, membros, dispositivos, locais, itens de inventário, painéis, regras de alerta, players de quiosque, câmeras, domínios, clientes, quantos por pessoa; -1 = sem limite), seus aplicativos, o preço mensal e se é vendido por cartão. Mudar os aplicativos de um plano instala ou remove em todos os espaços e organizações dele;
- **Admins da plataforma:** quem opera a instalação. Adicionar ou remover alguém pede um código recente, a plataforma sempre mantém um e ninguém remove a si mesmo. A pessoa precisa antes de uma conta com e-mail confirmado e depois configura os dois fatores para usar esses poderes;
- **Configurações:** todas as configurações da plataforma, como e-mail, NATS, vídeo e versões (D61). O ambiente guarda só a URL do banco e a chave de segredos.
- **Catálogo:** fabricantes, modelos de dispositivo e seus sensores;
- **Agentes de TV:** os compartilhados, usados por organizações que não têm os seus;
- **InfluxDB 3:** os servidores InfluxDB compartilhados, seus bancos e a qual organização cada banco está atribuído;
- **Sites:** todos os sites gerenciados e plataformas pares, os sites canário e as **versões** assinadas;
- **Saúde da plataforma:** verificações do Prometheus.

### Autenticação em dois fatores

Qualquer pessoa pode ligar a autenticação em dois fatores pelo escudo ao lado do seu e-mail no cabeçalho. Ela usa um aplicativo autenticador e dá códigos de recuperação. Depois disso, entrar com senha pede um código.

Um admin da plataforma **precisa** tê-la ligada. Uma conta de admin sem ela, ou cujo último código tem mais de 12 horas, funciona como uma conta comum: o `/admin` pede para configurar ou pede um código antes.
- Alterar configurações da plataforma e adicionar administradores enterprise precisam de um código dos últimos 15 minutos. Se o seu for mais antigo, a página pede um e depois continua.
- Um dispositivo confiável pula o código ao entrar, mas nunca para a administração da plataforma. Personificar outro usuário está desligado.
- Todo admin da plataforma recebe um e-mail quando um admin confirma de um dispositivo novo, desliga os dois fatores ou quando alguém vira admin da plataforma.
- Se você perder o aplicativo e os códigos de recuperação, rode `bun scripts/admin-2fa-reset.ts <email>` em `apps/api` no servidor. Ele desliga os dois fatores dessa conta e encerra as sessões dela, e a próxima entrada configura de novo.
