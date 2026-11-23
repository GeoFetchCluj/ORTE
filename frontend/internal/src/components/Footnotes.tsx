export function SafetyFootnote() {
  return (
    <footer className="footnote">
      <p>
        <strong>Inspection priority screening only. This is not an operational safety order.</strong>{" "}
        CFR's ≥ 50 °C summer heat measure (24 June 2025) is not an absolute physical buckling
        threshold: the AGIFER investigation at Sîrca–Podu Iloaiei (29 June 2022) found buckling at
        46 °C after recent track works. Any automated operational speed restriction requires a
        formal EU Regulation 402/2013 (CSM-RA) safety assessment.
      </p>
      <p className="credits">
        Landsat 9 C2 L2SP courtesy of the U.S. Geological Survey · Timetable: CFR Călători via
        data.gov.ro (OGL-ROU-1.0) · Track geometry & basemap © OpenStreetMap contributors (ODbL) ·
        Meteorology: ERA5-Land / Open-Meteo (CC BY 4.0)
      </p>
    </footer>
  );
}
