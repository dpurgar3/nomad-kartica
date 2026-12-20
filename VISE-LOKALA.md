# Kartica vjernosti za više lokala

Ista aplikacija sada radi za **više lokala**. Svaki lokal ima svoj OIB, svoje goste i kartice, svoje osoblje s vlastitim PIN-ovima i svoja pravila. Podaci jednog lokala nikad se ne vide u drugom.

Gosti ne nose nikakve kartice: sve ide preko **QR koda na mobitelu**.

## Adrese

| Adresa | Za koga |
|---|---|
| `/` i `/osoblje`, `/admin` | zadani lokal (NOMAd), sve radi kao prije |
| `/v/<oznaka>/` | gosti lokala (QR s ove adrese ide na stol ili uz blagajnu) |
| `/v/<oznaka>/osoblje` | osoblje lokala (PIN osoblja) |
| `/v/<oznaka>/admin` | vlasnik lokala (vlasnički PIN): pregled, postavke, osoblje, logotip |
| `/platforma` | ti (PIN platforme): otvaranje lokala, produljenje probe, isključivanje, novi PIN vlasnika |
| `/registracija` | samostalna registracija lokala uz pozivnu šifru (ako je uključena) |

## Što vlasnik lokala podešava (Admin → Postavke)

- naziv, podnaslov, adresa, e-mail, boja kartice i logotip
- **dokaz posjeta**: gost skenira fiskalni račun, ili konobar skenira QR kartice gosta, ili oboje
- **bodovanje**: fiksni bodovi po računu/posjetu ili bodovi prema potrošnji (po euru)
- najmanji iznos računa, broj posjeta dnevno po gostu, koliko dugo račun vrijedi, provjera OIB-a lokala na računu
- nagrada: koliko bodova, što gost dobije, koliko dana vrijedi
- Wi-Fi za goste
- osoblje: dodavanje, promjena PIN-a, uklanjanje

## Kako gost dokazuje posjet bez kartice

1. Gost jednom skenira QR lokala, upiše ime, mobitel i PIN i dobije karticu u pregledniku.
2. U načinu „QR kartice“ gost pokaže **svoj QR** (kartica `KRT:<broj>`), a konobar ga skenira na ekranu osoblja, upiše iznos (ako ga lokal traži) i potvrdi posjet.
3. U načinu „račun“ gost fotografira fiskalni račun; poslužitelj čita QR računa i (po želji) OIB izdavatelja.
4. Kad skupi dovoljno bodova, gost dobije QR nagrade (`NMD-XXXX-XXXX`) koji konobar skenira i potvrdi. Nagrada vrijedi samo u lokalu u kojem je nastala.

## Probno razdoblje

Novi lokal dobiva **30 dana probe** (možeš odrediti drugačije i produljiti na `/platforma`). Kad proba istekne ili se lokal isključi, blokiraju se nove kartice i novi bodovi. Gosti i dalje mogu preuzeti i iskoristiti nagrade koje su već zaradili.

## Postavke poslužitelja (Render)

| Postavka | Opis |
|---|---|
| `PLATFORM_PIN` | PIN za `/platforma`, najmanje 8 znakova. Bez njega je platforma isključena. |
| `VENUE_INVITE_CODE` | pozivna šifra za `/registracija`. Prazno = registracija zatvorena (lokale otvaraš samo ti). |
| `DEFAULT_VENUE_SLUG` | oznaka zadanog lokala (zadano `nomad`) |
| `ADMIN_PIN`, `STAFF_PIN_MARINA`, `STAFF_PIN_MATIJA` | PIN-ovi zadanog lokala (NOMAd); mijenjaju se samo ovdje |

Ostale postavke zadanog lokala (`REWARD_POINTS`, `WIFI_*` …) upisuju se u bazu **samo pri prvom pokretanju**; poslije se mijenjaju u `/admin → Postavke`.

## Nadogradnja postojeće baze

Pri prvom pokretanju nove inačice baza se sama nadogradi: postojeći gosti, računi, nagrade i uređaji prelaze u lokal NOMAd (id 1), brojevi kartica i prijave gostiju ostaju isti. Prije prve nadogradnje na Renderu **napravi kopiju** datoteke `data/nomad.db`.

## Sigurnost

- PIN-ovi se spremaju samo kao hash (scrypt), a vlasnički PIN novog lokala prikazuje se **jednom**.
- Prijava osoblja i vlasnika vrijedi samo za lokal u kojem je izvršena; token gosta vrijedi samo u njegovom lokalu.
- U kodu koji dobivaju posjetitelji nema ključeva ni tajni; PIN-ovi i šifre postoje samo na poslužitelju.
- Wi-Fi lozinka je (kao i prije) vidljiva svakome tko otvori karticu lokala, pa je nemoj koristiti za ništa osim gostinske mreže.
