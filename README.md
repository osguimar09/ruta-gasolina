# RutaGasolina

Aplicación web estática (desplegada en **GitHub Pages**, sin consumo de cuota de Render) para encontrar **la mejor gasolinera real en tu trayecto A → B** en España.

## Qué calcula exactamente

Para cada gasolinera cercana a tu ruta directa **A → B**, calcula su **coste total efectivo**:

$$\text{Coste Total Real} = (L \times P) + \left(\frac{\Delta D}{100} \times C \times P\right) + \left(\frac{\Delta T_{\text{total}}}{60} \times V_h\right)$$

1. **Precio oficial MITECO ($P$):** consulta la API oficial del Ministerio para la Transición Ecológica en tiempo real (con caché local en IndexedDB y respaldo en `data/stations.json`).
2. **Combustible quemado en el desvío ($\Delta D$):** calcula la ruta real por carretera `A → Gasolinera → B` y resta la ruta directa `A → B` para saber cuántos kilómetros extra haces (ida y vuelta) y cuánta gasolina gastas según el consumo de tu coche ($C$).
3. **Tiempo extra y tráfico ($\Delta T_{\text{total}}$):**
   - **Modo automático (sin clave):** combina el tiempo real de desvío por carretera (OSRM) con congestión estimada según la hora punta en España y si el desvío entra en zona urbana lenta o sale en autovía.
   - **Modo tráfico real en vivo (opcional):** en el botón de ajustes (⚙) puedes pegar una clave gratuita de **TomTom Routing API** (se guarda solo en tu navegador) para usar atascos en directo minuto a minuto.

Al elegir la ganadora, puedes abrir con un clic la ruta completa **A → Gasolinera → B** directamente en **Google Maps** o **Waze**.

## Desarrollo y tests

```bash
node --test tests/optimizer.test.mjs
```
