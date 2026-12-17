/**
 * Gestor del mapa interactivo con Leaflet.
 * Dibuja la ruta directa A -> B, el desvío seleccionado A -> S -> B,
 * y marcadores tipo píldora con el precio real de cada gasolinera evaluada.
 */

export class RouteMap {
  /**
   * @param {string} containerId
   * @param {(stationId: string) => void} onSelectStation
   */
  constructor(containerId, onSelectStation) {
    this.onSelectStation = onSelectStation;
    this.map = L.map(containerId, {
      zoomControl: false,
      attributionControl: true,
    }).setView([40.0, -3.5], 6);

    L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    // Teselas Esri World Street Map: limpias, modernas, sin clave API ni marcas de agua
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 18,
      }
    ).addTo(this.map);

    this.baseRouteLayer = null;
    this.viaRouteLayer = null;
    this.endpointMarkers = [];
    this.stationMarkers = new Map();
  }

  clearAll() {
    if (this.baseRouteLayer) {
      this.map.removeLayer(this.baseRouteLayer);
      this.baseRouteLayer = null;
    }
    if (this.viaRouteLayer) {
      this.map.removeLayer(this.viaRouteLayer);
      this.viaRouteLayer = null;
    }
    for (const m of this.endpointMarkers) {
      this.map.removeLayer(m);
    }
    this.endpointMarkers = [];

    for (const m of this.stationMarkers.values()) {
      this.map.removeLayer(m);
    }
    this.stationMarkers.clear();
  }

  /**
   * Pinta la ruta base A -> B, los marcadores de origen/destino y las gasolineras candidatas.
   */
  renderResults({ origin, destination, baseGeometry, rankedStations, selectedId }) {
    this.clearAll();

    // 1. Ruta directa (discontinua gris azulada para comparar con el desvío)
    if (baseGeometry && baseGeometry.length > 1) {
      this.baseRouteLayer = L.polyline(baseGeometry, {
        color: '#64748b',
        weight: 4,
        opacity: 0.6,
        dashArray: '8, 8',
      }).addTo(this.map);
    }

    // 2. Marcadores A y B
    const originIcon = L.divIcon({
      className: 'map-endpoint-wrapper',
      html: '<div class="map-endpoint map-endpoint-a">A</div>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
    const destIcon = L.divIcon({
      className: 'map-endpoint-wrapper',
      html: '<div class="map-endpoint map-endpoint-b">B</div>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    this.endpointMarkers.push(
      L.marker([origin.lat, origin.lon], { icon: originIcon })
        .bindTooltip(`Origen: ${origin.shortLabel}`, { direction: 'top' })
        .addTo(this.map),
      L.marker([destination.lat, destination.lon], { icon: destIcon })
        .bindTooltip(`Destino: ${destination.shortLabel}`, { direction: 'top' })
        .addTo(this.map)
    );

    // 3. Marcadores de gasolineras evaluadas
    for (const st of rankedStations) {
      const isWinner = st.rank === 1;
      const isSelected = st.id === selectedId;
      const icon = this._createStationIcon(st, isWinner, isSelected);
      const marker = L.marker([st.lat, st.lon], {
        icon,
        zIndexOffset: isSelected ? 1000 : isWinner ? 800 : 100 - st.rank,
      }).addTo(this.map);

      marker.on('click', () => {
        if (this.onSelectStation) this.onSelectStation(st.id);
      });

      this.stationMarkers.set(st.id, { marker, station: st });
    }

    // 4. Pintar ruta con parada en la estación seleccionada
    const active = rankedStations.find((s) => s.id === selectedId) || rankedStations[0];
    if (active) {
      this.highlightStation(active.id, rankedStations);
    }

    // 5. Ajustar vista al recorrido completo (compensando el panel flotante izquierdo en escritorio)
    const boundsPoints = [];
    if (baseGeometry) boundsPoints.push(...baseGeometry);
    for (const st of rankedStations) boundsPoints.push([st.lat, st.lon]);
    if (boundsPoints.length > 0) {
      const isDesktop = typeof window !== 'undefined' && window.innerWidth > 900;
      this.map.fitBounds(L.latLngBounds(boundsPoints), {
        paddingTopLeft: isDesktop ? [460, 48] : [42, 42],
        paddingBottomRight: [48, 48],
        maxZoom: 14,
      });
    }
  }

  /**
   * Actualiza el resaltado de la estación seleccionada y dibuja su ruta A -> S -> B.
   */
  highlightStation(selectedId, rankedStations) {
    if (this.viaRouteLayer) {
      this.map.removeLayer(this.viaRouteLayer);
      this.viaRouteLayer = null;
    }

    let selectedStation = null;
    for (const [id, entry] of this.stationMarkers.entries()) {
      const st = rankedStations.find((s) => s.id === id) || entry.station;
      const isWinner = st.rank === 1;
      const isSelected = id === selectedId;
      entry.marker.setIcon(this._createStationIcon(st, isWinner, isSelected));
      entry.marker.setZIndexOffset(isSelected ? 1000 : isWinner ? 800 : 100 - st.rank);
      if (isSelected) selectedStation = st;
    }

    if (selectedStation?.geometry?.length > 1) {
      this.viaRouteLayer = L.polyline(selectedStation.geometry, {
        color: '#0f766e',
        weight: 5,
        opacity: 0.92,
      }).addTo(this.map);
    }
  }

  _createStationIcon(st, isWinner, isSelected) {
    const classes = ['price-pin'];
    if (isWinner) classes.push('is-winner');
    if (isSelected) classes.push('is-selected');
    const badge = isWinner ? `<span class="pin-rank">#1</span>` : '';
    return L.divIcon({
      className: 'price-pin-wrapper',
      html: `<div class="${classes.join(' ')}">${badge}<span>${st.price.toFixed(3)}€</span></div>`,
      iconSize: [74, 28],
      iconAnchor: [37, 14],
    });
  }

  invalidateSize() {
    this.map.invalidateSize();
  }
}
