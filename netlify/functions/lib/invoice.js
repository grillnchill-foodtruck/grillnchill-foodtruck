/**
 * lib/invoice.js
 * ----------------------------------------------------------------------------
 * Erzeugt aus einer Bestellung
 *   1. eine PDF-Rechnung (lesbar, zum Ablegen und Ausdrucken)
 *   2. eine XRechnung im CII-Format (UN/CEFACT Cross Industry Invoice),
 *      wie sie EN 16931 zugrunde legt – maschinenlesbar für die Buchhaltung
 *
 * Zum Stand der E-Rechnung in Deutschland:
 * Seit 01.01.2025 müssen Unternehmen strukturierte E-Rechnungen EMPFANGEN
 * können. Die Pflicht, sie auch AUSZUSTELLEN, greift gestaffelt ab 2027
 * (Umsatz über 800.000 EUR) bzw. 2028 (alle). Bis dahin sind PDF und Papier
 * mit Zustimmung des Empfängers weiterhin zulässig. Wir liefern deshalb
 * schon jetzt beides: das PDF für den Menschen, das XML für die Buchhaltung.
 *
 * Bewusst NICHT behauptet: Das PDF ist kein PDF/A-3 mit eingebettetem XML
 * (also kein vollständiges ZUGFeRD). Dafür braucht es PDF/A-Konformität samt
 * Farbprofil und XMP-Metadaten. Die beigelegte XRechnung ist aber für sich
 * genommen ein gültiges E-Rechnungsformat.
 * ----------------------------------------------------------------------------
 */

const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');

/* Logo für den Rechnungskopf. Liegt im Projektstamm; Netlify bündelt es über
   included_files in netlify.toml mit. Fehlt es, bleibt der Kopf schlicht –
   eine Rechnung darf daran nicht scheitern. */
function logoBuffer() {
  const kandidaten = [
    path.join(__dirname, '..', '..', '..', 'logo.png'),
    path.join(process.env.LAMBDA_TASK_ROOT || '.', 'logo.png'),
    path.join(process.cwd(), 'logo.png'),
  ];
  for (const k of kandidaten) {
    try { if (fs.existsSync(k)) return fs.readFileSync(k); } catch (e) {}
  }
  return null;
}

const VERKAEUFER = {
  name: "Grill'n Chill Yildiz und Öztas GbR",
  strasse: 'Im Teich 9',
  plz: '49152',
  ort: 'Bad Essen',
  land: 'DE',
  ustId: 'DE459954473',
  mail: 'info@grillnchill-foodtruck.de',
  tel: '+49 151 18 54 06 04',
};

const z = (n) => Number(n) || 0;
const eur = (n) => z(n).toFixed(2).replace('.', ',') + ' €';
const num = (n) => z(n).toFixed(2);

/* Schrift: Inter, eingebettet über lib/pdf-schrift.js (seit 15.12.2026, wie
   Gutschein, Angebot und Catering-Rechnung). Damit stehen ş, ğ, ı, İ und ç in
   Namen, Firmen und Adressen so auf der Rechnung, wie die Kundschaft sie
   geschrieben hat. Fehlen die Schriftdateien, fällt alles auf Helvetica und
   die Latin-1-Ersetzungen zurück, die Rechnung entsteht trotzdem. */
const schrift = require('./pdf-schrift');

/* Bankverbindung für Überweisungen (Firmen-Sammelrechnung). Steht nicht im
   Repo, sondern in Netlify: RECHNUNG_IBAN, RECHNUNG_BIC, RECHNUNG_KONTOINHABER. */
function bankverbindung() {
  const iban = String(process.env.RECHNUNG_IBAN || '').replace(/\s+/g, '').toUpperCase();
  if (!iban) return null;
  return {
    iban,
    ibanLesbar: iban.replace(/(.{4})/g, '$1 ').trim(),
    bic: String(process.env.RECHNUNG_BIC || '').replace(/\s+/g, '').toUpperCase(),
    inhaber: String(process.env.RECHNUNG_KONTOINHABER || VERKAEUFER.name),
  };
}

function zahlungsText(order) {
  // Firmen-Mittag: Sammelrechnung, zahlbar per Überweisung (Paket firmen)
  if (order.payment === 'firma') {
    return `Überweisung bis ${order.faelligAm || ''} (${Number(order.zahlungsziel) || 14} Tage), Verwendungszweck ${order.invoiceNo || ''}`;
  }
  if (order.payment !== 'sumup') return 'Vor Ort (bar oder Karte)';
  const c = order.card || {};
  const marke = c.type ? String(c.type).charAt(0) + String(c.type).slice(1).toLowerCase() : null;
  if (marke && c.last4) return `Online – ${marke} •••• ${c.last4}`;
  if (marke) return `Online – ${marke}`;
  return 'Online bezahlt (SumUp)';
}

/* --------------------------------------------------------------------------
   PDF
   -------------------------------------------------------------------------- */
function buildInvoicePdf(order) {
  // Catering-Rechnungen (Anzahlung, Schluss, Storno) haben ein eigenes Layout
  if (order && /^catering_/.test(String(order.art || ''))) return require('./catering-rechnung').rechnungPdf(order);
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 50 });
      const S = schrift.einrichten(doc);
      const F = S.normal, FB = S.fett, T = S.text;
      const teile = [];
      doc.on('data', (d) => teile.push(d));
      doc.on('end', () => resolve(Buffer.concat(teile)));
      doc.on('error', reject);

      const L = 50, R = 545, B = R - L;
      const grau = '#666666', dunkel = '#1A1A1A', linie = '#DDDDDD';

      // Kopf: Logo links, daneben Titel und Anschrift
      const logo = logoBuffer();
      let kopfX = L;
      if (logo) {
        try { doc.image(logo, L, 46, { fit: [54, 54] }); kopfX = L + 66; } catch (e) {}
      }
      doc.fillColor(dunkel).font(FB).fontSize(20).text('Rechnung', kopfX, 50);
      doc.font(F).fontSize(9).fillColor(grau)
        .text(T(VERKAEUFER.name), kopfX, 78)
        .text(`${T(VERKAEUFER.strasse)} · ${VERKAEUFER.plz} ${T(VERKAEUFER.ort)}`, kopfX)
        .text(`USt-IdNr. ${VERKAEUFER.ustId}`, kopfX);

      // Rechnungsdaten rechts
      const rechtsX = 350;
      doc.fontSize(9).fillColor(grau);
      const zeile = (label, wert, y) => {
        doc.font(F).text(label, rechtsX, y, { width: 95 });
        doc.font(FB).fillColor(dunkel).text(T(wert), rechtsX + 100, y, { width: 95, align: 'right' });
        doc.fillColor(grau);
      };
      zeile('Rechnungsnummer', order.invoiceNo || '', 50);
      zeile('Rechnungsdatum', order.invoiceDate || '', 63);
      if (order.sammel) {
        // Sammelrechnung (Firmen-Mittag): ein Monat statt eines Tages
        zeile('Leistungszeitraum', order.leistungsmonat || '', 76);
        zeile('Fällig am', order.faelligAm || '', 89);
      } else {
        zeile('Leistungsdatum', order.serviceDate || order.invoiceDate || '', 76);
        zeile('Bestellung', order.reference || '', 89);
      }

      // Empfänger
      let y = 130;
      doc.font(F).fontSize(8).fillColor(grau).text('RECHNUNGSEMPFÄNGER', L, y);
      y += 13;
      const a = order.invoiceAddress || {};
      // Höhe messen wie bei den Positionen: eine zweizeilige Firma lief sonst in die Straße
      const anschrift = (txt, zeilenhoehe) => {
        const mehr = doc.heightOfString(txt, { width: B }) - doc.heightOfString('X', { width: B });
        doc.text(txt, L, y, { width: B });
        y += zeilenhoehe + Math.max(0, mehr);
      };
      doc.font(FB).fontSize(11).fillColor(dunkel);
      anschrift(T(order.company || ''), 15);
      doc.font(F).fontSize(10).fillColor(dunkel);
      if (a.street) anschrift(T(a.street), 13);
      if (a.zip || a.city) anschrift(T(`${a.zip || ''} ${a.city || ''}`.trim()), 13);
      if (order.ustIdKunde) { doc.fillColor(grau).fontSize(9).text(`USt-IdNr. ${T(order.ustIdKunde)}`, L, y); y += 13; doc.fillColor(dunkel); }
      if (order.sammel) {
        y += 10;
        doc.font(F).fontSize(9.5).fillColor(dunkel).text(T(
          `Sammelrechnung Firmen-Mittag für ${order.sammel.anzahl} Bestellungen im Leistungszeitraum `
          + `${order.leistungszeitraum || ''}. Jede Position nennt Liefertag und Besteller.`), L, y, { width: B });
        y = doc.y;
      }

      // Positionen
      y += 22;
      doc.moveTo(L, y).lineTo(R, y).strokeColor(linie).stroke();
      y += 8;
      doc.font(FB).fontSize(8).fillColor(grau);
      doc.text('POSITION', L, y);
      doc.text('MENGE', 330, y, { width: 45, align: 'right' });
      doc.text('EINZEL', 385, y, { width: 65, align: 'right' });
      doc.text('BETRAG', 460, y, { width: 85, align: 'right' });
      y += 14;
      doc.moveTo(L, y).lineTo(R, y).strokeColor(linie).stroke();
      y += 9;

      doc.font(F).fontSize(9.5).fillColor(dunkel);
      (order.items || []).forEach((i) => {
        const einzel = z(i.price) || (z(i.total) / Math.max(1, i.qty));
        const h = doc.heightOfString(T(i.name), { width: 270 });
        doc.text(T(i.name), L, y, { width: 270 });
        doc.text(String(i.qty), 330, y, { width: 45, align: 'right' });
        doc.text(eur(einzel), 385, y, { width: 65, align: 'right' });
        doc.text(eur(i.total), 460, y, { width: 85, align: 'right' });
        y += Math.max(h, 12) + 6;
        if (y > 690) { doc.addPage(); y = 60; }
      });

      // Summen. Bei langen Listen (Sammelrechnung) nicht über den Seitenrand
      // laufen: der Block braucht gut 150 pt.
      if (y > 620) { doc.addPage(); y = 60; }
      y += 4;
      doc.moveTo(300, y).lineTo(R, y).strokeColor(linie).stroke();
      y += 9;
      const summe = (label, wert, fett, farbe) => {
        doc.font(fett ? FB : F).fontSize(fett ? 11 : 9.5)
          .fillColor(farbe || (fett ? dunkel : grau));
        const txt = T(label);
        // Zeilenhoehe messen statt fest weiterzuruecken: lange Gutscheincodes
        // brechen um, sonst laeuft die zweite Zeile in die naechste Position.
        const hoehe = doc.heightOfString(txt, { width: 150 });
        doc.text(txt, 300, y, { width: 150 });
        doc.text(wert, 460, y, { width: 85, align: 'right' });
        y += Math.max(hoehe, fett ? 14 : 11) + (fett ? 4 : 3);
      };
      summe('Zwischensumme', eur(order.subtotal));
      const dealTeil = Math.min(z(order.dealDiscount), z(order.discount));
      if (dealTeil > 0) summe('Geburtstags-Deal', '- ' + eur(dealTeil), false, '#3D6B34');
      if (z(order.discount) - dealTeil > 0.004) {
        const code = (order.promo && order.promo.code) || order.voucherCode;
        summe(code ? `Rabatt (Code ${code})` : 'Rabatt', '- ' + eur(z(order.discount) - dealTeil), false, '#3D6B34');
      }
      if (z(order.loyaltyDiscount) > 0) summe(order.loyaltyType === 'menu' ? 'Menü aufs Haus' : 'Treuebonus', '- ' + eur(order.loyaltyDiscount), false, '#3D6B34');
      if (z(order.deliveryFee) > 0) summe('Liefergebühr', eur(order.deliveryFee));

      (order.vat || []).forEach((v) => {
        const satz = String(v.satz).replace('.', ',');
        summe(`Netto ${satz} %`, eur(v.netto));
        summe(`zzgl. ${satz} % USt.`, eur(v.steuer));
      });
      if (z(order.tip) > 0) {
        summe(trinkgeldImVat(order)
          ? 'Trinkgeld (inkl. 19 % USt.)'
          : 'Trinkgeld (freiwillig, 0 % USt.)', eur(order.tip));
      }

      y += 3;
      doc.moveTo(300, y).lineTo(R, y).strokeColor('#999999').stroke();
      y += 9;
      summe('Gesamtbetrag', eur(order.total), true);

      // Fuß
      y += 14;
      doc.font(F).fontSize(9).fillColor(grau);
      doc.text(`Zahlung: ${T(zahlungsText(order))}`, L, y, { width: B });
      y = Math.max(y + 13, doc.y);
      if (order.payment === 'firma') {
        const bank = bankverbindung();
        if (bank) {
          doc.text(T(`Bankverbindung: ${bank.inhaber} · IBAN ${bank.ibanLesbar}${bank.bic ? ' · BIC ' + bank.bic : ''}`), L, y, { width: B });
          y = Math.max(y + 13, doc.y);
        }
      } else {
        doc.text(order.mode === 'delivery' ? 'Lieferung' : 'Abholung am Foodtruck', L, y);
      }
      if (z(order.total) <= 0) {
        y += 13;
        doc.text('Der Rechnungsbetrag ist durch die ausgewiesenen Abzüge vollständig ausgeglichen.', L, y, { width: B });
      }
      y += 26;
      doc.fontSize(8).fillColor('#999999')
        .text(`${T(VERKAEUFER.name)} · ${T(VERKAEUFER.strasse)} · ${VERKAEUFER.plz} ${T(VERKAEUFER.ort)} · ${VERKAEUFER.mail} · ${VERKAEUFER.tel}`,
          L, y, { width: B });

      doc.end();
    } catch (e) { reject(e); }
  });
}

/* --------------------------------------------------------------------------
   XRechnung / CII (EN 16931)
   -------------------------------------------------------------------------- */
const x = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/* Datum als JJJJMMTT, wie das Format es verlangt (Code 102). */
function ymd(deDatum) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(deDatum || ''));
  if (m) return m[3] + m[2] + m[1];
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}

const r2 = (n) => Math.round((z(n) + Number.EPSILON) * 100) / 100;

/* Steckt das Trinkgeld in der Steueraufstellung?
   Seit dem 17.08.2026 wird es auf Wunsch des Betreibers mit 19 % versteuert
   und geht im Shop mit in die 19%-Zeile ein. AELTERE Rechnungssaetze tragen
   es noch steuerfrei ausserhalb der Aufstellung. Beim Neuerzeugen (ZIP,
   Einzel-PDF) muss eine alte Rechnung ihre DAMALIGE Behandlung behalten –
   eine einmal gestellte Rechnung wird nicht rueckwirkend umgetaxt.
   Erkennbar an der Summe: neu = Steuerzeilen decken den Gesamtbetrag ab,
   alt = es fehlt genau das Trinkgeld. */
function trinkgeldImVat(order) {
  const tip = z(order.tip);
  if (tip <= 0) return false;
  const vatBrutto = r2((order.vat || []).reduce((n, v) => n + z(v.brutto), 0));
  return Math.abs(vatBrutto - z(order.total)) < 0.02;
}

/* --------------------------------------------------------------------------
   Rechenwerk der XRechnung
   --------------------------------------------------------------------------
   EN 16931 prüft die Beträge gegeneinander; ein Dokument, dessen Summen nicht
   aufgehen, wird von der Buchhaltung des Empfängers abgewiesen. Zu erfüllen:

     BR-CO-10  Zeilensumme      = Summe aller Positionen
     BR-CO-13  Bemessung        = Zeilensumme − Nachlässe + Zuschläge
     BR-CO-15  Endbetrag        = Bemessung + Steuerbetrag
     BR-S-08   je Steuersatz    = Summe der Positionen dieses Satzes
                                  (abzgl. Nachlässe, zzgl. Zuschläge)

   Drei Dinge standen dem im Weg:

   1. Jede Position bekam pauschal 7 %. Ein Menü ist aber beides zugleich –
      Speise 7 %, Getränk 19 %. Deshalb liefert der Shop je Position den
      Bruttoanteil je Satz mit (vatSplit); eine Position mit zwei Sätzen wird
      hier auf ZWEI Zeilen aufgeteilt, denn eine Zeile trägt genau einen Satz.

   2. Rabatt und Liefergebühr steckten nur in der Steueraufstellung, nicht in
      den Zeilen. Sie erscheinen jetzt als Nachlass bzw. Zuschlag auf
      Dokumentebene, je Steuersatz getrennt.

   3. Das Trinkgeld war im Endbetrag enthalten, aber in keiner Bemessungs-
      grundlage – damit ging BR-CO-15 nicht auf. Es steht jetzt als eigener
      Zuschlag ohne Steuer.

   Der Nachlass wird zum Schluss aus der Differenz abgeleitet statt frei
   gerundet. So bleibt die Kette auch dann exakt, wenn sich beim Runden der
   einzelnen Zeilen Cent-Reste ergeben.
   -------------------------------------------------------------------------- */
function rechneXml(order) {
  const saetze = (order.vat || []).map(v => z(v.satz));
  const zeilen = [];
  const bruttoJeSatz = {};   // Warenwert je Satz, vor Rabatt

  (order.items || []).forEach((i) => {
    const gesamt = z(i.total);
    // Anteile je Satz. Fehlt die Angabe (Altbestand), wird der Betrag im
    // Verhaeltnis der Steueraufstellung verteilt – nie pauschal auf 7 %.
    let anteile = i.vatSplit && typeof i.vatSplit === 'object' ? i.vatSplit : null;
    if (!anteile) {
      if (saetze.length === 1) anteile = { [saetze[0]]: gesamt };
      else {
        const summe = (order.vat || []).reduce((n, v) => n + z(v.brutto), 0);
        anteile = {};
        (order.vat || []).forEach(v => {
          anteile[z(v.satz)] = summe > 0 ? gesamt * (z(v.brutto) / summe) : 0;
        });
      }
    }
    Object.keys(anteile).forEach(k => {
      const satz = z(k);
      const brutto = z(anteile[k]);
      if (brutto <= 0) return;
      const netto = r2(brutto / (1 + satz / 100));
      bruttoJeSatz[satz] = (bruttoJeSatz[satz] || 0) + brutto;
      // Bei geteilten Positionen sagt der Zusatz, welcher Teil gemeint ist –
      // sonst stuende derselbe Name zweimal mit verschiedenen Saetzen da.
      const geteilt = Object.keys(anteile).filter(kk => z(anteile[kk]) > 0).length > 1;
      zeilen.push({
        name: geteilt ? `${i.name} (${satz === 19 ? 'Getränkeanteil' : 'Speisenanteil'})` : i.name,
        qty: z(i.qty) || 1, satz, netto,
      });
    });
  });

  const zeilenSumme = r2(zeilen.reduce((n, p) => n + p.netto, 0));
  const warenBrutto = Object.values(bruttoJeSatz).reduce((n, b) => n + b, 0);
  const gebuehr = z(order.deliveryFee);
  const trinkgeld = z(order.tip);
  // true: Trinkgeld ist mit 19 % versteuert und steckt in der 19%-Zeile
  //       -> hier als Netto-Zuschlag zum Satz 19, Steuer kommt aus order.vat.
  // false (Altbestand): steuerfreier Zuschlag ausserhalb der Aufstellung.
  const tipVersteuert = trinkgeldImVat(order);
  const tipNetto = tipVersteuert ? r2(trinkgeld / 1.19) : 0;

  // Liefergebuehr als Zuschlag, je Satz im Verhaeltnis der Warenanteile –
  // dieselbe Verteilung, die der Shop fuer die Steueraufstellung nutzt.
  const zuschlaege = [];
  const nachlaesse = [];
  (order.vat || []).forEach(v => {
    const satz = z(v.satz);
    const anteil = warenBrutto > 0 ? (bruttoJeSatz[satz] || 0) / warenBrutto : 0;
    let zuschlag = gebuehr > 0 ? r2((gebuehr * anteil) / (1 + satz / 100)) : 0;
    if (zuschlag > 0) zuschlaege.push({ satz, betrag: zuschlag, grund: 'Liefergebühr' });
    if (satz === 19 && tipNetto > 0) {
      zuschlaege.push({ satz: 19, betrag: tipNetto, grund: 'Trinkgeld' });
      zuschlag = r2(zuschlag + tipNetto);   // fuer die Ableitung des Nachlasses
    }

    // Ableiten statt runden: was uebrig bleibt, ist der Nachlass.
    const zeilenSatz = r2(zeilen.filter(p => p.satz === satz).reduce((n, p) => n + p.netto, 0));
    const rest = r2(zeilenSatz + zuschlag - z(v.netto));
    if (rest > 0) nachlaesse.push({ satz, betrag: rest, grund: 'Rabatt' });
    else if (rest < 0) zuschlaege.push({ satz, betrag: r2(-rest), grund: 'Rundungsausgleich' });
  });

  const nachlassSumme = r2(nachlaesse.reduce((n, p) => n + p.betrag, 0));
  // Beim versteuerten Trinkgeld steckt der Netto-Anteil bereits in den
  // Zuschlaegen; nur das steuerfreie Trinkgeld des Altbestands kommt oben drauf.
  const zuschlagSumme = r2(zuschlaege.reduce((n, p) => n + p.betrag, 0)
                          + (tipVersteuert ? 0 : trinkgeld));
  const bemessung = r2(zeilenSumme - nachlassSumme + zuschlagSumme);
  const steuer = r2((order.vat || []).reduce((n, v) => n + z(v.steuer), 0));
  const endbetrag = r2(bemessung + steuer);

  // Weicht das vom gespeicherten Gesamtbetrag ab, stimmen die Ausgangsdaten
  // nicht. Wir melden es, liefern aber die in sich schluessige Rechnung.
  if (Math.abs(endbetrag - z(order.total)) > 0.02) {
    console.error('XRechnung: Endbetrag', endbetrag, 'weicht von total', z(order.total),
                  'ab –', order.invoiceNo);
  }

  return { zeilen, zeilenSumme, nachlaesse, zuschlaege, nachlassSumme, zuschlagSumme,
           bemessung, steuer, endbetrag, trinkgeld, tipVersteuert };
}

function buildInvoiceXml(order) {
  // Für Catering-Rechnungen gibt es (noch) keine XRechnung, siehe lib/catering-rechnung.js
  if (order && /^catering_/.test(String(order.art || ''))) return null;
  const a = order.invoiceAddress || {};
  const b = rechneXml(order);
  // Firmen-Sammelrechnung: Überweisung mit Fälligkeit und Abrechnungszeitraum
  const firma = order.payment === 'firma';
  const bank = firma ? bankverbindung() : null;
  const zeitraum = firma && order.leistungszeitraum
    ? String(order.leistungszeitraum).split(' bis ').map(ymd) : null;

  const positionen = b.zeilen.map((p, idx) => `    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${idx + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>${x(p.name)}</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice><ram:ChargeAmount>${num(p.netto / Math.max(1, p.qty))}</ram:ChargeAmount></ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="H87">${p.qty}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode>
          <ram:RateApplicablePercent>${num(p.satz)}</ram:RateApplicablePercent>
        </ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>${num(p.netto)}</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`).join('\n');

  const steuerBloecke = (order.vat || []).map(v => `      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>${num(v.steuer)}</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:BasisAmount>${num(v.netto)}</ram:BasisAmount>
        <ram:CategoryCode>S</ram:CategoryCode>
        <ram:RateApplicablePercent>${num(v.satz)}</ram:RateApplicablePercent>
      </ram:ApplicableTradeTax>`).join('\n')
    // Steuerfreier Trinkgeld-Block NUR fuer den Altbestand (vor 17.08.2026):
    // neue Rechnungen versteuern das Trinkgeld mit 19 %, es steckt dann in
    // der 19%-Zeile aus order.vat und im Zuschlag oben.
    + (b.trinkgeld > 0 && !b.tipVersteuert ? `\n      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>0.00</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:ExemptionReason>Freiwilliges Trinkgeld – kein Entgelt für eine Leistung</ram:ExemptionReason>
        <ram:BasisAmount>${num(b.trinkgeld)}</ram:BasisAmount>
        <ram:CategoryCode>E</ram:CategoryCode>
        <ram:RateApplicablePercent>0.00</ram:RateApplicablePercent>
      </ram:ApplicableTradeTax>` : '');

  const abschlaege = [
    ...b.nachlaesse.map(p => ({ ...p, zuschlag: false, kat: 'S' })),
    ...b.zuschlaege.map(p => ({ ...p, zuschlag: true, kat: 'S' })),
    ...(b.trinkgeld > 0 && !b.tipVersteuert
      ? [{ satz: 0, betrag: b.trinkgeld, grund: 'Trinkgeld', zuschlag: true, kat: 'E' }] : []),
  ].map(p => `      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>${p.zuschlag}</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>${num(p.betrag)}</ram:ActualAmount>
        <ram:Reason>${x(p.grund)}</ram:Reason>
        <ram:CategoryTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>${p.kat}</ram:CategoryCode>
          <ram:RateApplicablePercent>${num(p.satz)}</ram:RateApplicablePercent>
        </ram:CategoryTradeTax>
      </ram:SpecifiedTradeAllowanceCharge>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>urn:cen.eu:en16931:2017</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${x(order.invoiceNo)}</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${ymd(order.invoiceDate)}</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
${positionen}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>${x(VERKAEUFER.name)}</ram:Name>
        <ram:PostalTradeAddress>
          <ram:PostcodeCode>${x(VERKAEUFER.plz)}</ram:PostcodeCode>
          <ram:LineOne>${x(VERKAEUFER.strasse)}</ram:LineOne>
          <ram:CityName>${x(VERKAEUFER.ort)}</ram:CityName>
          <ram:CountryID>${x(VERKAEUFER.land)}</ram:CountryID>
        </ram:PostalTradeAddress>
        <ram:SpecifiedTaxRegistration>
          <ram:ID schemeID="VA">${x(VERKAEUFER.ustId)}</ram:ID>
        </ram:SpecifiedTaxRegistration>
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>${x(order.company)}</ram:Name>
        <ram:PostalTradeAddress>
          <ram:PostcodeCode>${x(a.zip)}</ram:PostcodeCode>
          <ram:LineOne>${x(a.street)}</ram:LineOne>
          <ram:CityName>${x(a.city)}</ram:CityName>
          <ram:CountryID>DE</ram:CountryID>
        </ram:PostalTradeAddress>${order.ustIdKunde ? `
        <ram:SpecifiedTaxRegistration>
          <ram:ID schemeID="VA">${x(order.ustIdKunde)}</ram:ID>
        </ram:SpecifiedTaxRegistration>` : ''}
      </ram:BuyerTradeParty>
      <ram:BuyerOrderReferencedDocument><ram:IssuerAssignedID>${x(order.reference)}</ram:IssuerAssignedID></ram:BuyerOrderReferencedDocument>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery>
      <ram:ActualDeliverySupplyChainEvent>
        <ram:OccurrenceDateTime><udt:DateTimeString format="102">${ymd(order.serviceDate || order.invoiceDate)}</udt:DateTimeString></ram:OccurrenceDateTime>
      </ram:ActualDeliverySupplyChainEvent>
    </ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement>${firma ? `
      <ram:PaymentReference>${x(order.invoiceNo)}</ram:PaymentReference>` : ''}
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:TypeCode>${firma ? '58' : (order.payment === 'sumup' ? '68' : '10')}</ram:TypeCode>
        <ram:Information>${x(zahlungsText(order))}</ram:Information>${firma && bank ? `
        <ram:PayeePartyCreditorFinancialAccount>
          <ram:IBANID>${x(bank.iban)}</ram:IBANID>
          <ram:AccountName>${x(bank.inhaber)}</ram:AccountName>
        </ram:PayeePartyCreditorFinancialAccount>${bank.bic ? `
        <ram:PayeeSpecifiedCreditorFinancialInstitution>
          <ram:BICID>${x(bank.bic)}</ram:BICID>
        </ram:PayeeSpecifiedCreditorFinancialInstitution>` : ''}` : ''}
      </ram:SpecifiedTradeSettlementPaymentMeans>
${steuerBloecke}${firma && zeitraum ? `
      <ram:BillingSpecifiedPeriod>
        <ram:StartDateTime><udt:DateTimeString format="102">${zeitraum[0]}</udt:DateTimeString></ram:StartDateTime>
        <ram:EndDateTime><udt:DateTimeString format="102">${zeitraum[1]}</udt:DateTimeString></ram:EndDateTime>
      </ram:BillingSpecifiedPeriod>` : ''}
${abschlaege}${firma ? `
      <ram:SpecifiedTradePaymentTerms>
        <ram:Description>${x('Zahlbar innerhalb von ' + (Number(order.zahlungsziel) || 14) + ' Tagen ohne Abzug')}</ram:Description>
        <ram:DueDateDateTime><udt:DateTimeString format="102">${ymd(order.faelligAm)}</udt:DateTimeString></ram:DueDateDateTime>
      </ram:SpecifiedTradePaymentTerms>` : ''}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${num(b.zeilenSumme)}</ram:LineTotalAmount>
        <ram:ChargeTotalAmount>${num(b.zuschlagSumme)}</ram:ChargeTotalAmount>
        <ram:AllowanceTotalAmount>${num(b.nachlassSumme)}</ram:AllowanceTotalAmount>
        <ram:TaxBasisTotalAmount>${num(b.bemessung)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">${num(b.steuer)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${num(b.endbetrag)}</ram:GrandTotalAmount>
        <ram:DuePayableAmount>${num(b.endbetrag)}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}

module.exports = { buildInvoicePdf, buildInvoiceXml, zahlungsText, trinkgeldImVat };

/* --------------------------------------------------------------------------
   Nachtragen fehlender Felder aus dem Bestellarchiv
   --------------------------------------------------------------------------
   Rechnungen, die vor der Erweiterung des Datensatzes entstanden sind, haben
   weder Zwischensumme noch Rabatt oder Gutscheincode gespeichert. Beim
   Neuerzeugen des PDFs fehlten dadurch genau diese Zeilen.
   Das Bestellarchiv (Store "orders", Schluessel o:<Referenz>) haelt die
   vollstaendige Bestellung – von dort laesst sich das nachziehen, solange die
   Bestellung noch nicht nach 90 Tagen geloescht wurde.
   -------------------------------------------------------------------------- */
async function ergaenzeAusBestellung(rec, ordersStore) {
  // Nur eingreifen, wenn wirklich etwas fehlt
  if (!rec || rec.subtotal != null || !rec.reference || !ordersStore) return rec;
  try {
    const key = 'o:' + String(rec.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
    const eintrag = await ordersStore.get(key, { type: 'json' });
    const o = eintrag && eintrag.order;
    if (!o) return rec;
    const nimm = (feld, ersatz) => (rec[feld] != null ? rec[feld] : (o[feld] != null ? o[feld] : ersatz));
    return {
      ...rec,
      subtotal: nimm('subtotal', null),
      discount: nimm('discount', 0),
      dealDiscount: nimm('dealDiscount', 0),
      loyaltyDiscount: nimm('loyaltyDiscount', 0),
      loyaltyType: nimm('loyaltyType', null),
      deliveryFee: nimm('deliveryFee', 0),
      promo: nimm('promo', null),
      voucherCode: nimm('voucherCode', null),
      card: nimm('card', null),
      tip: nimm('tip', 0),
    };
  } catch (e) { return rec; }
}

module.exports.ergaenzeAusBestellung = ergaenzeAusBestellung;
