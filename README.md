# Lanterna

Hub leggero per home server Linux: gestisci i container Docker e tieni d'occhio lo stato del sistema da un'unica pagina, anche da smartphone.

- CPU (utilizzo e temperatura), RAM, uptime
- Spazio dischi con stato SMART e temperatura reali, senza mai svegliare un HDD in standby
- Salute dei dischi (settori danneggiati) con avviso quando qualcosa peggiora
- Attività dei dischi nelle ultime 24 ore: quando hanno lavorato, quali container o servizi li hanno usati, risvegli e accensioni dell'HDD
- Container Docker: stato, avvio, arresto, riavvio e RAM usata da ciascuno
- Versione dei container e aggiornamento con un clic
- Scheda di rete: velocità del collegamento, IP locale e traffico (30 minuti, 24 ore, mesi)
- Tailscale: stato e dispositivi online, con quelli che stanno usando il server (facoltativo)
- Riavvio e spegnimento del server host, anche programmati a un orario, seguiti dalla pagina fino al ritorno online
- Avviso quando serve un riavvio dopo gli aggiornamenti di sistema
- Lanterna si aggiorna da sola con un pulsante quando esce una nuova versione
- Accesso tramite **abbinamento dispositivi**: niente password, il dispositivo viene ricordato

## Compatibilità

Lanterna funziona su qualsiasi server **Linux con Docker** (immagini per `amd64` e `arm64`).

| Funzione | Requisito sull'host |
|---|---|
| Container, CPU, RAM, dischi, scheda di rete | Linux con Docker |
| Stato SMART e standby dei dischi | Dischi fisici e container `privileged` |
| Chi ha usato i dischi | cgroup v2 (predefinito su Ubuntu 22.04+, Debian 11+, Fedora) |
| Tailscale | Tailscale installato (facoltativo: senza, la sua voce non compare) |
| Riavvio e spegnimento | systemd con D-Bus (systemd-logind) |
| Autoaggiornamento | immagine con tag che segue gli aggiornamenti (`:latest`) |

- **Supporto completo:** Debian, Ubuntu, Linux Mint, Fedora, Rocky/Alma Linux, Arch, Proxmox VE, Raspberry Pi OS a 64 bit (Pi 4/5).
- **Supporto parziale:** Unraid, Alpine e altri sistemi senza systemd funzionano, ma riavvio e spegnimento no: imposta `POWER_ACTIONS=false`. Su Synology/QNAP SMART e alimentazione potrebbero non funzionare.
- **Non supportati:** Raspberry Pi OS a 32 bit (nessuna immagine `armv7`); Docker Desktop su Windows/macOS, dove si vedrebbe la macchina virtuale di Docker e non il computer reale.

## Installazione

```bash
mkdir -p ~/lanterna && cd ~/lanterna
curl -O https://raw.githubusercontent.com/NicolasK98/lanterna/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/NicolasK98/lanterna/main/.env.example
docker compose up -d
docker logs lanterna   # qui trovi il codice di abbinamento
```

Apri `http://IP-DEL-SERVER:8081`, inserisci il codice e il dispositivo resterà abbinato.
Dal telefono puoi usare "Aggiungi a schermata Home" per averla come app.

## Aggiornamento

Quando esce una nuova versione, in alto accanto a "Online" compare il pulsante
**⬆ Aggiorna a vX.Y.Z**. Lanterna scarica la nuova immagine e si riavvia da sola; dopo circa
30 secondi la pagina si ricarica con la nuova versione. Dispositivi abbinati, programmazioni e
statistiche restano.

Come funziona: Lanterna non può ricreare il proprio container (fermandolo fermerebbe anche se
stessa), quindi avvia un container temporaneo "aiutante" dalla nuova immagine. L'aiutante ricrea
Lanterna con la stessa configurazione, attende che l'healthcheck sia "healthy" e poi si elimina.
Se la nuova versione non parte, rimette in funzione quella precedente.

Il pulsante compare solo se nel compose l'immagine segue gli aggiornamenti (`:latest` o `:0.4`).
Con una versione fissata (es. `:0.4.0`) resta l'avviso e si aggiorna a mano:

```bash
cd ~/lanterna
docker compose pull && docker compose up -d
```

Nel caso molto raro in cui l'aggiornamento si interrompa a metà (es. corrente che salta in quel
momento), potresti trovare il container fermo con un nome tipo `lanterna-lanterna-old-…`:
`docker compose up -d` rimette tutto a posto.

## Configurazione

Tutte le opzioni sono in [`.env.example`](.env.example).

| Variabile | Default | Descrizione |
|---|---|---|
| `LANTERNA_PORT` | `8081` | Porta esposta sull'host |
| `AUTH_MODE` | `device` | `device` = abbinamento dispositivi, `none` = nessuna protezione |
| `PAIRING_CODE` | casuale | Codice fisso di abbinamento; se vuoto viene generato a ogni avvio e stampato nei log |
| `DEVICE_TTL_DAYS` | `400` | Dopo quanti giorni di inattività un dispositivo va riabbinato |
| `DISK_LABELS` | `/=SSD Sistema` | Nomi dei dischi, es. `/=SSD Sistema,/mnt/storage=HDD Dati` |
| `POWER_ACTIONS` | `true` | Mostra i pulsanti riavvia/spegni |
| `TRUST_PROXY` | vuoto | Da impostare se Lanterna è dietro un reverse proxy (es. `1` o una subnet) |
| `UPDATE_CHECK` | `true` | Controlla su GitHub se esce una nuova versione e mostra il pulsante per aggiornare |
| `TZ` | fuso dell'host | Fuso orario di programmazione e log. Vuoto = rilevato dall'host; impostalo solo per forzarne uno diverso |

Vengono mostrati la root dell'host e i dischi montati in `/mnt`, `/media` e `/srv`.

## Aggiornamento dei container

Clicca sul nome di un container per vederne immagine, versione e stato. Se sul registro
(Docker Hub, GHCR, lscr.io...) esiste un'immagine più recente per lo stesso tag, compare
il pulsante **Aggiorna**, che:

1. scarica la nuova immagine;
2. ricrea il container con la stessa configurazione (porte, volumi, reti, variabili, etichette compose);
3. se qualcosa va storto, ripristina automaticamente il container precedente;
4. elimina le immagini rimaste inutilizzate (come `docker image prune`; container fermati, reti e volumi non vengono toccati).

Il risultato equivale a `docker compose pull && docker compose up -d` per quel servizio.

Limiti:
- immagini fissate a una versione (es. `:10.9.2`) vengono confrontate solo con lo stesso tag: per passare a una versione nuova cambia il tag nel compose;
- immagini create in locale (`build:`) o fissate a un digest non sono verificabili;
- solo registri pubblici;
- Lanterna stessa si aggiorna dal pulsante in alto (vedi [Aggiornamento](#aggiornamento)); i container usati da altri come rete (`network_mode: container:...`) vanno aggiornati con `docker compose`.

## Attività dei dischi

Clicca su un disco nella card **Hardware** per vedere le ultime 24 ore:

- una barra a fasce di 10 minuti: attivo, fermo, in standby (HDD);
- minuti di attività, dati letti e scritti;
- **chi ha usato il disco**: container Docker e servizi di sistema (Samba, journald, dockerd...),
  più "Sistema (kernel)" per le scritture del filesystem;
- per gli HDD, i **risvegli** (con orario e responsabile) e le accensioni del motore da SMART;
- per gli SSD, la vita consumata e il totale scritto;
- la **salute** da SMART: settori riallocati, in attesa e non correggibili (errori del supporto per
  NVMe). A zero va tutto bene; sopra zero accanto al disco compare **● ATTENZIONE**, e se il numero
  aumenta nelle 24 ore conviene fare subito un backup e sostituire il disco.

Come funziona, senza pesare sul server:

- una volta al minuto Lanterna legge `/proc/diskstats` e i file `io.stat` dei cgroup: sono contatori
  del kernel in memoria, leggerli non tocca i dischi;
- lo stato di standby di un HDD fermo viene controllato ogni 5 minuti con `hdparm -C`, che non fa
  ripartire il motore;
- **Lanterna non sveglia mai un HDD**: smartctl usa `-n standby` e un HDD fermo da più di 10 minuti
  non viene interrogato (la temperatura ricompare quando il disco torna attivo);
- i dati sono salvati in `data/disks.json` (pochi KB, sovrascritto una volta all'ora).

Richiede cgroup v2 (predefinito su Ubuntu 22.04+, Debian 11+, Fedora).

### Mettere in standby l'HDD quando non serve

Lanterna mostra lo stato ma non lo cambia: lo spegnimento del motore dopo un periodo di inattività
si imposta sull'host. Il modo più affidabile è `hd-idle`, che funziona con qualsiasi disco:

```bash
sudo apt install hd-idle
ls -l /dev/disk/by-id/ | grep -v part   # trova il nome stabile dell'HDD
sudo nano /etc/default/hd-idle
```

```bash
START_HD_IDLE=true
# -i 0 = nessun altro disco; questo HDD in standby dopo 3600 secondi (1 ora) di inattività
HD_IDLE_OPTS="-i 0 -a /dev/disk/by-id/ata-MODELLO_SERIALE -i 3600"
```

```bash
sudo systemctl enable --now hd-idle
```

Conviene un tempo lungo (30–60 minuti): ogni accensione del motore è a sua volta usura. Nella
tendina del disco, "Accensioni del motore (24 h)" dice se il ritmo è ragionevole (poche al giorno).

## Traffico di rete

In **Stato Rete** compare la scheda di rete principale del server (quella con la rotta verso
Internet) con la velocità del collegamento. Cliccandola si aprono IP locale, gateway, MAC e
il traffico ricevuto e inviato: ultimi 30 minuti, ultime 24 ore e totale per mese.

- Lanterna legge una volta al minuto i contatori di byte che il kernel aggiorna comunque:
  nessuna cattura di pacchetti, impatto sulle prestazioni trascurabile.
- I minuti restano solo in memoria; ore e mesi (ultimi 12) sono salvati in `data/traffic.json`,
  pochi KB sovrascritti una volta all'ora. Il file non cresce e non vengono scritti log.
- Viene conteggiato tutto il traffico della scheda, rete locale compresa.
- Se Lanterna si riavvia ma il server resta acceso, il traffico nel frattempo viene comunque
  conteggiato; al riavvio del server si perde al massimo l'ultimo minuto.

## Tailscale

Se sull'host c'è Tailscale, in **Stato Rete** compaiono il suo stato e i **dispositivi online**
della tua rete Tailscale. In cima quelli che stanno usando il server, con il tipo di connessione:
"diretta" (peer-to-peer) o "relay" (passa dai server di Tailscale, più lenta). Gli altri sono
segnati come "online". Senza Tailscale questa voce semplicemente non compare.

## Controllo Sistema

- **Riavvia / Spegni** chiedono conferma direttamente nella card. Dopo un riavvio la pagina mostra
  quando il server va offline e quando torna online, poi si ricarica da sola.
- **Riavvio consigliato**: su Debian e Ubuntu, quando degli aggiornamenti (es. il kernel) richiedono
  un riavvio, compare un avviso con i pacchetti coinvolti (letto da `/run/reboot-required`).

### Spegnimento programmato

In **Controllo Sistema → Programmazione** puoi impostare uno spegnimento o un riavvio
dell'host a un orario, una volta o ogni giorno. L'orario segue il fuso dell'host, rilevato in automatico (o `TZ`, se impostato).

- La programmazione è salvata in `data/schedule.json` e sopravvive ai riavvii di Lanterna.
- Se l'orario passa mentre il server o Lanterna sono spenti, l'azione **non** viene eseguita
  in ritardo: così il server non si spegne appena riacceso.
- Lanterna non può riaccendere il server: per quello servono Wake-on-LAN o il BIOS (RTC).

## Permessi richiesti

Lanterna controlla Docker e l'host, quindi ha privilegi elevati: **non esporla su Internet**, usala in LAN o tramite Tailscale.

| Mount | Perché |
|---|---|
| `/var/run/docker.sock` | Gestione dei container e autoaggiornamento |
| `/run/tailscale` | Stato di Tailscale e dispositivi online (facoltativo) |
| `/run/dbus/system_bus_socket` | Riavvio/spegnimento via systemd-logind |
| `/:/host:ro` | Spazio e attività dei dischi, schede di rete dell'host (sola lettura) |
| `privileged: true` | Lettura SMART e stato di standby dei dischi |

## Dati salvati

Tutto quello che Lanterna ricorda sta nella cartella `data/` accanto al compose (pochi KB):

| File | Contenuto |
|---|---|
| `devices.json` | Dispositivi abbinati |
| `schedule.json` | Spegnimento o riavvio programmato |
| `traffic.json` | Traffico di rete: ultime 24 ore e ultimi 12 mesi |
| `disks.json` | Attività dei dischi delle ultime 24 ore |
| `self-update.json` | Esito dell'ultimo autoaggiornamento |

Se elimini la cartella perdi solo questi dati: i dispositivi andranno riabbinati.

## Log

```bash
docker logs lanterna
```

Il `docker-compose.yml` limita i log a 3 file da 1 MB: i più vecchi vengono eliminati automaticamente.
Se aggiungi Lanterna a un compose esistente, copia anche la sezione `logging:`.

Per applicare lo stesso limite a **tutti** i container, crea o modifica `/etc/docker/daemon.json`:

```json
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
```

poi `sudo systemctl restart docker`. Vale solo per i container creati dopo: ricreali con `docker compose up -d --force-recreate`.

## Sviluppo

```bash
git clone https://github.com/NicolasK98/lanterna.git && cd lanterna
# in docker-compose.yml sostituisci "image:" con "build: ."
docker compose up -d --build
```

## Rilascio di una nuova versione

1. Aggiorna `version` in `package.json` e sposta le voci di `CHANGELOG.md` sotto la nuova versione
2. Fai commit e push su `main` e attendi che la CI sia verde
3. `git tag v0.2.0` e `git push origin v0.2.0`
4. GitHub Actions pubblica `ghcr.io/nicolask98/lanterna:0.2.0`, `:0.2` e `:latest` e crea la Release;
   chi usa `:latest` vede comparire il pulsante di aggiornamento

## Licenza

[MIT](LICENSE) © [NicolasK98](https://github.com/NicolasK98)
