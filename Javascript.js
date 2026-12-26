const map = L.map('map').setView([59.405, 17.86], 14);
    const routeLayer = L.layerGroup().addTo(map);
    const overgangsMarkorer = L.layerGroup().addTo(map);
    let linje175RuttData = null;

    const BUS_TIMEOUT = 15000;
    const busSenastSedd = {};

    let userMarker = null;
    let accuracyCircle = null;
    let userState = null;
    let bussAvgangsState = {};
    let hallplatsIndex = [];
    let minHallplats = null;
    let bussSenasteHastighet = {};
    let bussTidtabellsAvvikelse = {};

    map.locate({
      setView: false,
      maxZoom: 17,
      enableHighAccuracy: true,
      watch: true
    });

    map.on('locationfound', function(e) {
      userState = {
        lat: e.latlng.lat,
        lng: e.latlng.lng,
        accuracy: e.accuracy,
        timestamp: Date.now()
      };
      beraknaGangvagTillDestination();
      uppdateraMinHallplats(userState);

      if (!userMarker) {
        userMarker = L.circleMarker(e.latlng, {
          radius: 8,
          color: '#ffffff',
          weight: 3,
          fillColor: '#1677ff',
          fillOpacity: 1
        }).addTo(map);
      } else {
        userMarker.setLatLng(e.latlng);
      }

      if (!accuracyCircle) {
        accuracyCircle = L.circle(e.latlng, {
          radius: e.accuracy,
          color: '#1677ff',
          weight: 1,
          fillColor: '#1677ff',
          fillOpacity: 0.10
        }).addTo(map);
      } else {
        accuracyCircle.setLatLng(e.latlng);
        accuracyCircle.setRadius(e.accuracy);
      }
    });

    map.on('locationerror', function() {
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);

    // =====================================
    // SL REALTID â€“ BUSSPOSITIONER
    // =====================================
      
  const protoDefinition =
    'syntax = "proto2";' +
    'message FeedMessage { repeated FeedEntity entity = 2; }' +
    'message FeedEntity {' +
      'optional string id = 1;' +
      'optional TripUpdate trip_update = 3;' +
      'optional VehiclePosition vehicle = 4;' +
    '}' +
    'message TripUpdate {' +
      'optional TripDescriptor trip = 1;' +
      'repeated StopTimeUpdate stop_time_update = 2;' +
    '}' +
    'message StopTimeUpdate {' +
      'optional uint32 stop_sequence = 1;' +
      'optional string stop_id = 4;' +
      'optional StopTimeEvent arrival = 2;' +
      'optional StopTimeEvent departure = 3;' +
    '}' +
    'message StopTimeEvent {' +
      'optional int64 delay = 1;' +
      'optional int64 time = 2;' +
    '}' +
    'message VehiclePosition {' +
      'optional TripDescriptor trip = 1;' +
      'optional Position position = 2;' +
      'optional uint64 timestamp = 5;' +
      'optional VehicleDescriptor vehicle = 8;' +
    '}' +
    'message VehicleDescriptor {' +
      'optional string id = 1;' +
    '}' +
    'message TripDescriptor {' +
      'optional string trip_id = 1;' +
      'optional int32 schedule_relationship = 4;' +
      'optional string route_id = 5;' +
    '}' +
    'message Position {' +
      'required float latitude = 1;' +
      'required float longitude = 2;' +
      'optional float bearing = 3;' +
      'optional float speed = 4;' +
    '}';

  const FeedMessage = protobuf.parse(protoDefinition).root.lookupType('FeedMessage');

  const busMarkers = {};
  let busCountControl = null;

  function hamtaAvgangsText(key, tripId, lat, lng) {
    const avgang = avgangsDataPerTur[tripId];

    if (!avgang) return '';

    const avstand = beraknaAvstand(
      lat,
      lng,
      Number(avgang.lat),
      Number(avgang.lon)
    );

    if (avstand > 60) {
      delete bussAvgangsState[key];
      return '';
    }

    const historik = bussHistorik[key];

    if (!historik || historik.length < 2) return '';

    const foregaende = historik[historik.length - 2];

    const rorelse = beraknaAvstand(
      foregaende.lat,
      foregaende.lng,
      lat,
      lng
    );

    let state = bussAvgangsState[key];

    if (!state || state.tripId !== tripId) {
      state = {
        tripId: tripId,
        antalStillastaende: 0,
        starStill: false
      };

      bussAvgangsState[key] = state;
    }

    if (rorelse <= 5) {
      state.antalStillastaende++;
    } else {
      state.antalStillastaende = 0;
      state.starStill = false;
    }

    if (state.antalStillastaende >= 2) {
      state.starStill = true;
    }

    if (!state.starStill) return '';

    const delar = String(avgang.departure_time).split(':').map(Number);

    if (delar.length !== 3 || delar.some(n => !Number.isFinite(n))) {
      return '';
    }

    const avgangSekunder =
      delar[0] * 3600 + delar[1] * 60 + delar[2];

    const nu = new Date();

    const nuSekunder =
      nu.getHours() * 3600 +
      nu.getMinutes() * 60 +
      nu.getSeconds();

    const sekunderKvar = avgangSekunder - nuSekunder;

    const absolutTid = Math.abs(sekunderKvar);
    const timmar = Math.floor(absolutTid / 3600);
    const minuter = Math.floor((absolutTid % 3600) / 60);
    const sekunder = absolutTid % 60;

    const tidText = timmar > 0
      ? String(timmar).padStart(2, '0') + ':' +
        String(minuter).padStart(2, '0') + ':' +
        String(sekunder).padStart(2, '0')
      : String(minuter).padStart(2, '0') + ':' +
        String(sekunder).padStart(2, '0');

    if (sekunderKvar > 0) {
      return 'AvgÃ¥r om ' + tidText;
    }

    return '';
  }

  function arTurMotValdDestination(tripId) {
    if (!valdDestination) return false;

    const tur = hallplatsDataPerTur &&
      hallplatsDataPerTur[tripId];

    if (!tur || !Array.isArray(tur.hallplatser) ||
        tur.hallplatser.length < 2) {
      return false;
    }

    const forsta = normaliseraDestinationsnamn(
      tur.hallplatser[0].namn
    );

    const sista = normaliseraDestinationsnamn(
      tur.hallplatser[tur.hallplatser.length - 1].namn
    );

    if (valdDestination === 'Barkarby Ã¶vre') {
      return forsta === 'akalla' &&
        sista === 'barkarby station';
    }

    if (valdDestination === 'Akalla') {
      return forsta === 'barkarby station' &&
        sista === 'akalla';
    }

    return true;
  }

  function hamtaValdBussRutt() {
    if (!valdDestination || !valdGangvagsHallplats) {
      return null;
    }

    const shapeId = valdDestination === 'Barkarby Ã¶vre'
      ? '1014010000736916843'
      : '1014010000736916708';

    const shape = linje175RuttData?.shapes?.[shapeId];

    if (!Array.isArray(shape) || shape.length < 2) {
      return null;
    }

    const stopp = gangvagsAlternativ.find(
      s => s.stop_id === String(valdGangvagsHallplats.stop_id)
    );

    if (!stopp) return null;

    return {
      shape: shape,
      stopp: stopp
    };
  }

  function hamtaHallplatsensRuttDist(rutt) {
    let narmaste = null;

    rutt.shape.forEach(function(punkt) {
      const avstand = beraknaAvstand(
        rutt.stopp.lat,
        rutt.stopp.lon,
        Number(punkt.lat),
        Number(punkt.lon)
      );

      if (!narmaste || avstand < narmaste.avstand) {
        narmaste = {
          avstand: avstand,
          dist: Number(punkt.dist)
        };
      }
    });

    if (!narmaste || narmaste.avstand > 100) {
      return null;
    }

    return narmaste.dist;
  }

  function hamtaBussensRuttDist(lat, lng, shape) {
    let narmaste = null;

    shape.forEach(function(punkt) {
      const avstand = beraknaAvstand(
        lat,
        lng,
        Number(punkt.lat),
        Number(punkt.lon)
      );

      if (!narmaste || avstand < narmaste.avstand) {
        narmaste = {
          avstand: avstand,
          dist: Number(punkt.dist)
        };
      }
    });

    if (!narmaste || narmaste.avstand > 150) {
      return null;
    }

    return narmaste.dist;
  }
  
  function uppdateraBussensHastighet(key, historik) {
    if (!historik || historik.length < 2) return;

    let totalDistans = 0;
    let totalRorelseTid = 0;

    for (let i = 1; i < historik.length; i++) {
      const foregaende = historik[i - 1];
      const aktuell = historik[i];

      const tid = (aktuell.tid - foregaende.tid) / 1000;

      if (tid <= 0) continue;

      const avstand = beraknaAvstand(
        foregaende.lat,
        foregaende.lng,
        aktuell.lat,
        aktuell.lng
      );

      const delHastighet = avstand / tid;

      if (avstand > 3 && delHastighet >= 1 && delHastighet < 20) {
        totalDistans += avstand;
        totalRorelseTid += tid;
      }
    }

    if (totalRorelseTid <= 0 || totalDistans <= 0) return;

    const hastighet = totalDistans / totalRorelseTid;

    if (hastighet < 1 || hastighet > 15) return;

    const tidigare = bussSenasteHastighet[key];

    bussSenasteHastighet[key] = tidigare
      ? tidigare * 0.8 + hastighet * 0.2
      : hastighet;
  }
    
  function beraknaBussensETA(key, lat, lng) {
    const rutt = hamtaValdBussRutt();

    if (!rutt) return null;

    if (bussFramme[key]?.vidHallplats) {
      return 'Framme vid hÃ¥llplatsen!';
    }

    const tur = hallplatsDataPerTur[key];

    if (!tur || !Array.isArray(tur.hallplatser)) {
      return null;
    }

    const bussDist = hamtaBussensRuttDist(
      lat,
      lng,
      rutt.shape
    );

    if (bussDist === null) return null;

    const stopp = tur.hallplatser.map(h => {
      let narmast = null;

      rutt.shape.forEach(p => {
        const avstand = beraknaAvstand(
          Number(h.lat),
          Number(h.lon),
          Number(p.lat),
          Number(p.lon)
        );

        if (!narmast || avstand < narmast.avstand) {
          narmast = {
            avstand: avstand,
            dist: Number(p.dist)
          };
        }
      });

      if (!narmast || narmast.avstand > 100) {
        return null;
      }

      return {
        dist: narmast.dist,
        tid: h.departure_time,
        stop_id: String(h.stop_id)
      };
    });

    if (stopp.some(s => !s)) return null;

    const malIndex = stopp.findIndex(
      s => s.stop_id === String(valdGangvagsHallplats.stop_id)
    );

    if (malIndex < 0) return null;

    const malDist = stopp[malIndex].dist;

    if (bussDist >= malDist) return null;

    const nu = new Date();
    const midnatt = new Date(nu);
    midnatt.setHours(0, 0, 0, 0);

    const tider = stopp.map(s => {
      const delar = s.tid.split(':').map(Number);

      if (delar.length !== 3 ||
          delar.some(n => !Number.isFinite(n))) {
        return null;
      }

      return delar[0] * 3600 +
        delar[1] * 60 +
        delar[2];
    });

    if (tider.some(t => t === null)) return null;

    for (let i = 1; i < tider.length; i++) {
      while (tider[i] < tider[i - 1]) {
        tider[i] += 86400;
      }
    }

    let segment = -1;

    for (let i = 0; i < malIndex; i++) {
      if (
        bussDist >= stopp[i].dist &&
        bussDist < stopp[i + 1].dist
      ) {
        segment = i;
        break;
      }
    }

    if (segment < 0) return null;

    const dist1 = stopp[segment].dist;
    const dist2 = stopp[segment + 1].dist;

    const andel = (bussDist - dist1) / (dist2 - dist1);

    const forvantadTid =
      tider[segment] +
      (tider[segment + 1] - tider[segment]) * andel;

    const forvantadMs =
      midnatt.getTime() + forvantadTid * 1000;

    const avvikelse =
      (nu.getTime() - forvantadMs) / 1000;

    const tidigare = bussTidtabellsAvvikelse[key];

    bussTidtabellsAvvikelse[key] = tidigare === undefined
      ? avvikelse
      : tidigare * 0.8 + avvikelse * 0.2;

    const malTid =
      midnatt.getTime() + tider[malIndex] * 1000;

    const sekunderKvar =
      (malTid + bussTidtabellsAvvikelse[key] * 1000 -
        nu.getTime()) / 1000;

    if (sekunderKvar <= 0) {
      return 'Mindre Ã¤n 1 minut kvar';
    }

    return 'Cirka ' +
      Math.ceil(sekunderKvar / 60) +
      ' minuter kvar';
  }

  function hamtaAntalAterstaendeHallplatser(
    tripId,
    bussDist,
    hallplatsDist,
    shape
  ) {
    const tur = hallplatsDataPerTur[tripId];

    if (!tur || !Array.isArray(tur.hallplatser)) {
      return 0;
    }

    const malIndex = tur.hallplatser.findIndex(
      h => String(h.stop_id) ===
        String(valdGangvagsHallplats.stop_id)
    );

    if (malIndex < 0) return 0;

    let antal = 0;

    for (let i = 0; i < malIndex; i++) {
      const stopp = tur.hallplatser[i];

      let narmaste = null;

      shape.forEach(function(punkt) {
        const avstand = beraknaAvstand(
          Number(stopp.lat),
          Number(stopp.lon),
          Number(punkt.lat),
          Number(punkt.lon)
        );

        if (!narmaste || avstand < narmaste.avstand) {
          narmaste = {
            avstand: avstand,
            dist: Number(punkt.dist)
          };
        }
      });

      if (
        narmaste &&
        narmaste.avstand <= 100 &&
        narmaste.dist > bussDist + 30 &&
        narmaste.dist < hallplatsDist - 30
      ) {
        antal++;
      }
    }

    return antal;
  }

  function visaBussar(base64Data) {
    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const feed = FeedMessage.decode(bytes);

    const bounds = map.getBounds().pad(0.5);
    const seen = new Set();

    feed.entity.forEach(entity => {
      const vehicle = entity.vehicle;

      if (!vehicle || !vehicle.position) return;

      const pos = vehicle.position;
      const lat = pos.latitude;
      const lng = pos.longitude;
      const key = vehicle.trip?.tripId || (lat + ',' + lng);
      const fordonsId = vehicle.vehicle?.id || entity.id;

      const tripId = vehicle.trip ? vehicle.trip.tripId : '';
      
      busSenastSedd[key] = Date.now();

      if (!bussHistorik[key]) {
        bussHistorik[key] = [];
      }
      
      bussHistorik[key].push({
        lat: lat,
        lng: lng,
        tid: Date.now()
      });

      if (bussHistorik[key].length > 8) {
        bussHistorik[key].shift();
      }

      uppdateraBussensHastighet(key, bussHistorik[key]);

      const avgang = avgangsDataPerTur[tripId];
      const avgangstid = avgang?.departure_time || '';
      const senaste = senasteTurPerFordon[fordonsId];

      if (
        senaste &&
        (
          senaste.tripId !== tripId ||
          (
            avgangstid &&
            senaste.avgangstid &&
            senaste.avgangstid !== avgangstid
          )
        )
      ) {
        // Fordonet har fÃ¥tt en ny tur eller avgÃ¥ngstid
        bussTonarUt[key] = false;
        delete bussPassageState[key];
        delete bussFramme[key];

        const marker = busMarkers[key];
        const element = marker?.getElement()?.querySelector('.buss-inre');

        if (element) {
          element.style.opacity = '1';
        }
      }

      senasteTurPerFordon[fordonsId] = {
        tripId: tripId,
        avgangstid: avgangstid
      };

      if (!bounds.contains([lat, lng])) return;

      seen.add(key);

      const linje = linjeUppslag[tripId] || '?';

      if (!tillatnaLinjer.includes(String(linje))) return;

      if (!arTurMotValdDestination(tripId)) {
        if (busMarkers[key]) {
          map.removeLayer(busMarkers[key]);
          delete busMarkers[key];
        }

        delete bussMalpositioner[key];
        delete busSenastSedd[key];

        return;
      }

      const statusVidHallplats = uppdateraBussstatusVidHallplats(
        key,
        tripId,
        lat,
        lng,
        pos.bearing
      );

      const blinkklass = statusVidHallplats.blinkklass;

      const bussikon = L.divIcon({
        className: 'bussikon',
        html: '<div class="buss-inre" style="width:29px;height:29px;border-radius:50%;background:#174A78;color:white;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:12px;border:1.5px solid white;box-shadow:0 2px 4px rgba(0,0,0,0.4);">' + linje + '</div>',
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      if (!busMarkers[key]) {
        busMarkers[key] = L.marker([lat, lng], {
          icon: bussikon
        });

        busMarkers[key].on('add', function() {
          uppdateraBussPulsering(this, blinkklass === ' buss-vid-hallplats');
        });

        busMarkers[key].addTo(map);

        busMarkers[key]._etaTimer = null;

        busMarkers[key].on('mouseover', function() {
          const marker = this;

          function uppdateraETATooltip() {
            const position = marker.getLatLng();

            const rutt = hamtaValdBussRutt();

            if (!rutt) return;

            if (!bussFramme[key]?.vidHallplats) {
              const hallplatsDist = hamtaHallplatsensRuttDist(rutt);
              const bussDist = hamtaBussensRuttDist(
                position.lat,
                position.lng,
                rutt.shape
              );

              if (
                hallplatsDist === null ||
                bussDist === null ||
                bussDist >= hallplatsDist
              ) {
                return;
              }
            }

            const eta = beraknaBussensETA(
              key,
              position.lat,
              position.lng
            );

            // Visa ingen tooltip om ETA saknas.
            if (!eta) {
              if (marker._etaTooltip && map.hasLayer(marker._etaTooltip)) {
                map.removeLayer(marker._etaTooltip);
              }
              return;
            }

            if (!marker._etaTooltip) {
              marker._etaTooltip = L.tooltip({
                direction: 'top',
                offset: [0, -36],
                className: 'buss-eta-tooltip'
              });
            }

            marker._etaTooltip
              .setLatLng(position)
              .setContent(eta);

            if (!map.hasLayer(marker._etaTooltip)) {
              marker._etaTooltip.addTo(map);
            }
          }

          uppdateraETATooltip();

          marker._etaTimer = setInterval(
            uppdateraETATooltip,
            2000
          );
        });

        busMarkers[key].on('mouseout', function() {
          clearInterval(this._etaTimer);
          this._etaTimer = null;

          if (this._etaTooltip) {
            map.removeLayer(this._etaTooltip);
          }
        });

        busMarkers[key].on('mouseout', function() {
          clearInterval(this._etaTimer);
          this._etaTimer = null;

          if (this._etaTooltip) {
            map.removeLayer(this._etaTooltip);
          }
        });

        busMarkers[key].bindTooltip(
          'Trip ID: ' + tripId,
          {
            direction: 'top',
            offset: [0, -18],
            permanent: false
          }
        );

        busMarkers[key]._blinkklass = blinkklass;
      }

      animeraBussTillPosition(key, busMarkers[key], lat, lng);

      const avgangsText = hamtaAvgangsText(
        key,
        tripId,
        lat,
        lng
      );

      if (avgangsText) {
        const visningstext = avgangsText + ' (' + String(tripId).slice(-4) + ')';
        if (!busMarkers[key].getTooltip()) {
          busMarkers[key].bindTooltip(visningstext, {
            permanent: true,
            direction: 'top',
            offset: [0, -18],
            className: 'buss-avgang-tooltip'
          });
        } else {
          busMarkers[key].setTooltipContent(visningstext);
        }

        if (!busMarkers[key].isTooltipOpen()) {
          busMarkers[key].openTooltip();
        }
      } else if (busMarkers[key].getTooltip()) {
        // AvgÃ¥ngsskylten ska tas bort helt nÃ¤r bussen inte lÃ¤ngre stÃ¥r vid avgÃ¥ngsplatsen.
        busMarkers[key].closeTooltip();
        busMarkers[key].unbindTooltip();
      }

      if (busMarkers[key]._blinkklass !== blinkklass) {
        busMarkers[key].setIcon(bussikon);
        busMarkers[key]._blinkklass = blinkklass;

        uppdateraBussPulsering(
          busMarkers[key],
          blinkklass === ' buss-vid-hallplats'
        );
      }

      const markerElement = busMarkers[key]?.getElement()?.querySelector('.buss-inre');
      if (markerElement) {
        markerElement.style.opacity = bussTonarUt[key] ? '0.35' : '1';
      }
    });

    Object.keys(busMarkers).forEach(key => {
      const senastSedd = busSenastSedd[key] || 0;

      if (
        !seen.has(key) &&
        Date.now() - senastSedd > BUS_TIMEOUT
      ) {
        map.removeLayer(busMarkers[key]);
        delete busMarkers[key];
        delete busSenastSedd[key];
      }
    });

    if (!busCountControl) {
      busCountControl = L.control({ position: 'topright' });

      busCountControl.onAdd = function() {
        this.container = L.DomUtil.create('div', 'leaflet-control');
        this.container.style.cssText =
          'background:white;padding:8px 12px;border-radius:6px;font-weight:bold;';
        return this.container;
      };

      busCountControl.addTo(map);
    }
  }

  function uppdateraBussPulsering(marker, skaPulsera) {
    marker._bussAnimation?.cancel();
    marker._bussAnimation = null;

    if (!skaPulsera) return;

    const e = marker.getElement()?.querySelector('.buss-inre');

    if (e) {
      marker._bussAnimation = e.animate(
        [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0.15, transform: 'scale(1.5)' },
          { opacity: 1, transform: 'scale(1)' }
        ],
        { duration: 1200, iterations: Infinity }
      );
    }
  }
  
  let bussHamtningPagar = false;

  function hamtaRealtidsbussar() {
    setTimeout(hamtaRealtidsbussar, 2000);

    if (bussHamtningPagar) return;

    bussHamtningPagar = true;

    fetch('https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=busspositioner')
      .then(response => {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(data => {
        senasteBussData = data;
        visaSenasteBussData();
      })
      .catch(error => {
        console.error('Fel vid hÃ¤mtning av bussdata:', error);
      })
      .finally(() => {
        bussHamtningPagar = false;
      });
  }

  // Samma linjefilter anvÃ¤nds fÃ¶r bÃ¥de bussar och hÃ¥llplatsindex.
  const tillatnaLinjer = ['175']; //, '550', '552H', '552V', '567', '590'];

  var linjeUppslag = {};
  var bussHistorik = {};
  var bussFramme = {};
  var bussTonarUt = {};
  var bussPassageState = {};
  var senasteTurPerFordon = {};
  var senasteBussData = null;
  var bussMalpositioner = {};
  var bussAnimationTimer = null;
   
  function animeraBussTillPosition(key, marker, lat, lng) {
    let b = bussMalpositioner[key];

    if (!b) {
      const aktuell = marker.getLatLng();

      b = {
        marker: marker,
        startLat: aktuell.lat,
        startLng: aktuell.lng,
        malLat: lat,
        malLng: lng,
        startTid: performance.now(),
        duration: 3200
      };

      bussMalpositioner[key] = b;

    } else {
      b.marker = marker;

      if (b.malLat !== lat || b.malLng !== lng) {
        const nu = performance.now();
        const progress = Math.min((nu - b.startTid) / b.duration, 1);

        b.startLat = b.startLat + (b.malLat - b.startLat) * progress;
        b.startLng = b.startLng + (b.malLng - b.startLng) * progress;

        b.malLat = lat;
        b.malLng = lng;
        b.startTid = nu;
      }
    }

    if (bussAnimationTimer === null) {
      bussAnimationTimer = requestAnimationFrame(animeraBussPositioner);
    }
  }



  function animeraBussPositioner(nu) {
    let aktiv = false;

    Object.keys(bussMalpositioner).forEach(key => {
      const b = bussMalpositioner[key];

      const progress = Math.min(
        (nu - b.startTid) / b.duration,
        1
      );

      const lat = b.startLat + (b.malLat - b.startLat) * progress;
      const lng = b.startLng + (b.malLng - b.startLng) * progress;

      b.marker.setLatLng([
        Math.round(lat * 1000000) / 1000000,
        Math.round(lng * 1000000) / 1000000
      ]);

      if (progress < 1) {
        aktiv = true;
      }
    });

    if (aktiv) {
      bussAnimationTimer = requestAnimationFrame(animeraBussPositioner);
    } else {
      bussAnimationTimer = null;
    }
  }

  function visaSenasteBussData() {
    if (!senasteBussData) return;
    if (Object.keys(linjeUppslag).length === 0) return;

    try {
      visaBussar(senasteBussData);
    } catch (error) {
      console.error('Fel vid visning av bussdata:', error);
    }
  }

  hamtaRealtidsbussar();

  function beraknaAvstand(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const rad = v => v * Math.PI / 180;

    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);

    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1)) *
      Math.cos(rad(lat2)) *
      Math.sin(dLon / 2) ** 2;

    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function laddaLinjeUppslag() {
    console.log('Startar hÃ¤mtning av linjeuppslag via API');
    fetch(
      'https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=linjeuppslag'
    )
      .then(response => {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function(result) {
        linjeUppslag = result;
        console.log('Linjeuppslag hÃ¤mtat:', Object.keys(result).length, 'turer');
        visaSenasteBussData();
      })
      .catch(function(error) {
        console.error('Kunde inte ladda linjeuppslag:', error);
      });
  }

  let avgangsDataPerTur = {};

  function laddaAvgangsData() {
    fetch(
      'https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=avgangsdata'
    )
      .then(response => {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function(result) {
        avgangsDataPerTur = result || {};
        window.avgangsDataPerTur = avgangsDataPerTur;

        console.log(
          'AvgÃ¥ngsdata hÃ¤mtad:',
          Object.keys(avgangsDataPerTur).length,
          'turer'
        );
      })
      .catch(function(error) {
        console.error('Kunde inte ladda avgÃ¥ngsdata:', error);
      });
  }

  let hallplatsDataPerTur = {};

  window.hallplatsDataPerTur = hallplatsDataPerTur;

  function normaliseraHallplatsNamn(namn) {
    return String(namn || '').trim().toLocaleLowerCase('sv-SE');
  }

  function byggHallplatsIndex() {
    const unika = new Map();
    const aktivaLinjer = new Set(tillatnaLinjer.map(String));

    Object.values(hallplatsDataPerTur).forEach(tur => {
      // Ta bara med hÃ¥llplatser fÃ¶r de linjer appen fÃ¶ljer.
      if (!aktivaLinjer.has(String(tur.linje))) return;

      (tur.hallplatser || []).forEach(h => {
        if (!h.stop_id ||
            !Number.isFinite(Number(h.lat)) ||
            !Number.isFinite(Number(h.lon))) return;

        if (!unika.has(String(h.stop_id))) {
          unika.set(String(h.stop_id), {
            stop_id: String(h.stop_id),
            namn: h.namn,
            lat: Number(h.lat),
            lon: Number(h.lon)
          });
        }
      });
    });

    hallplatsIndex = Array.from(unika.values());

  }

  function uppdateraMinHallplats(position) {
    if (!position || !hallplatsIndex.length) return;
    if (!Number.isFinite(position.lat) || !Number.isFinite(position.lng)) return;
    if (Number(position.accuracy) > 150) return;

    let kandidat = null;
    let kandidatAvstand = Infinity;

    hallplatsIndex.forEach(h => {
      const avstand = beraknaAvstand(position.lat, position.lng, h.lat, h.lon);
      if (avstand < kandidatAvstand) {
        kandidat = h;
        kandidatAvstand = avstand;
      }
    });

    // VÃ¤lj inte en hÃ¥llplats lÃ¥ngt utanfÃ¶r det geografiska dataunderlaget.
    if (!kandidat || kandidatAvstand > 1200) {
      if (minHallplats) {
        minHallplats = null;
        aterstallBussstatusForNyHallplats();
      }
      ritaOvergangsgranser();
      return;
    }

    if (minHallplats) {
      const nuvarandeAvstand = beraknaAvstand(
        position.lat, position.lng, minHallplats.lat, minHallplats.lon
      );

      // Undvik att GPS-brus vÃ¤xlar mellan tvÃ¥ plattformar vid samma hÃ¥llplats.
      const sammaNamn = normaliseraHallplatsNamn(kandidat.namn) ===
        normaliseraHallplatsNamn(minHallplats.namn);
      if (sammaNamn && kandidatAvstand <= nuvarandeAvstand + 25) {
        ritaOvergangsgranser();
        return;
      }
      if (!sammaNamn && kandidatAvstand >= nuvarandeAvstand - 20) {
        ritaOvergangsgranser();
        return;
      }
    }

    const hallplatsHarBytts = !minHallplats ||
      String(minHallplats.stop_id) !== String(kandidat.stop_id);
    minHallplats = kandidat;
    if (hallplatsHarBytts) aterstallBussstatusForNyHallplats();
    ritaOvergangsgranser();
  }

  function aterstallBussstatusForNyHallplats() {
    Object.keys(bussTonarUt).forEach(key => {
      bussTonarUt[key] = false;
      const element = busMarkers[key]?.getElement()?.querySelector('.buss-inre');
      if (element) element.style.opacity = '1';
    });

    bussPassageState = {};
    Object.keys(bussFramme).forEach(key => {
      bussFramme[key].vidHallplats = false;
      bussFramme[key].antalStillastaende = 0;
    });
  }

  function hittaHallplatsForTur(tur) {
    if (!tur || !minHallplats || !Array.isArray(tur.hallplatser)) return null;

    const exakt = tur.hallplatser.find(h =>
      String(h.stop_id) === String(minHallplats.stop_id)
    );
    if (exakt) return exakt;

    // Motsatt riktning kan ha ett annat stop_id fÃ¶r samma fysiska hÃ¥llplats.
    const namn = normaliseraHallplatsNamn(minHallplats.namn);
    let basta = null;
    let bastaAvstand = Infinity;

    tur.hallplatser.forEach(h => {
      if (normaliseraHallplatsNamn(h.namn) !== namn) return;
      const avstand = beraknaAvstand(
        minHallplats.lat,
        minHallplats.lon,
        Number(h.lat),
        Number(h.lon)
      );
      if (avstand < bastaAvstand) {
        basta = h;
        bastaAvstand = avstand;
      }
    });

    return bastaAvstand <= 100 ? basta : null;
  }

  function tidTillSekunder(tid) {
    if (typeof tid !== 'string') return null;
    const delar = tid.split(':').map(Number);
    if (delar.length !== 3 || delar.some(n => !Number.isFinite(n))) return null;
    if (delar[0] < 0 || delar[1] < 0 || delar[1] > 59 || delar[2] < 0 || delar[2] > 59) return null;
    return delar[0] * 3600 + delar[1] * 60 + delar[2];
  }

  function beraknaOvergangsgransForHallplats(malStopId, gangtidMinuter, malLat, malLon, hallplatsNamn) {
    const grupper = new Map();

    Object.values(hallplatsDataPerTur || {}).forEach(tur => {
      if (String(tur.linje) !== '175' || !Array.isArray(tur.hallplatser)) return;

      const malIndex = tur.hallplatser.findIndex(h =>
        String(h.stop_id) === String(malStopId)
      );
      if (malIndex <= 0) return;

      const mal = tur.hallplatser[malIndex];
      const malTid = tidTillSekunder(mal.departure_time);
      if (malTid === null) return;

      for (let i = 0; i < malIndex; i++) {
        const hallplats = tur.hallplatser[i];
        const tid = tidTillSekunder(hallplats.departure_time);
        if (tid === null) continue;

        let restidSekunder = malTid - tid;
        if (restidSekunder < 0) restidSekunder += 24 * 3600;
        if (restidSekunder <= 0 || restidSekunder > 3 * 3600) continue;

        const lat = Number(hallplats.lat);
        const lon = Number(hallplats.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const id = String(hallplats.stop_id || '');
        if (!id) continue;

        if (!grupper.has(id)) {
          grupper.set(id, {
            stopId: id,
            namn: hallplats.namn || '',
            lat: lat,
            lon: lon,
            restider: []
          });
        }
        grupper.get(id).restider.push(restidSekunder / 60);
      }
    });

    const mal = {
      stopId: String(malStopId),
      namn: hallplatsNamn,
      lat: Number(malLat),
      lon: Number(malLon),
      medelRestid: 0
    };

    const punkter = Array.from(grupper.values()).map(h => ({
      ...h,
      medelRestid: h.restider.reduce((sum, value) => sum + value, 0) / h.restider.length
    }));
    punkter.push(mal);

    const gransMinuter = gangtidMinuter + 2;
    const fore = punkter
      .filter(h => h.medelRestid > gransMinuter)
      .sort((a, b) => a.medelRestid - b.medelRestid)[0];
    if (!fore) return null;

    const efter = punkter
      .filter(h => h.medelRestid <= gransMinuter)
      .sort((a, b) => b.medelRestid - a.medelRestid)[0];

    const nedre = efter || mal;
    if (!Number.isFinite(nedre.lat) || !Number.isFinite(nedre.lon)) return null;

    const spann = fore.medelRestid - nedre.medelRestid;
    if (!(spann > 0)) return null;

    const andel = Math.max(0, Math.min(1, (fore.medelRestid - gransMinuter) / spann));

    return {
      lat: fore.lat + (nedre.lat - fore.lat) * andel,
      lon: fore.lon + (nedre.lon - fore.lon) * andel,
      gangtidMinuter: gangtidMinuter,
      gransMinuter: gransMinuter,
      foregaendeHallplats: fore.namn,
      nastaHallplats: nedre.namn || hallplatsNamn,
      foreLat: fore.lat,
      foreLon: fore.lon,
      nastaLat: nedre.lat,
      nastaLon: nedre.lon
    };
  }

  function skapaTvarmarkering(grans) {
    const lat = grans.lat;
    const lon = grans.lon;

    // Riktningen mellan hÃ¥llplatserna rÃ¤knas om till meter.
    const meterPerGradLat = 111320;
    const meterPerGradLon = 111320 * Math.cos(lat * Math.PI / 180);
    const dx = (grans.nastaLon - grans.foreLon) * meterPerGradLon;
    const dy = (grans.nastaLat - grans.foreLat) * meterPerGradLat;
    const langd = Math.hypot(dx, dy);

    if (!Number.isFinite(langd) || langd < 1) return null;

    // TvÃ¤rslÃ¥n lÃ¤ggs vinkelrÃ¤tt mot bussens fÃ¤rdriktning.
    const halvaLangdenMeter = 18;
    const offsetLon = (-dy / langd * halvaLangdenMeter) / meterPerGradLon;
    const offsetLat = (dx / langd * halvaLangdenMeter) / meterPerGradLat;

    return [
      [lat - offsetLat, lon - offsetLon],
      [lat + offsetLat, lon + offsetLon]
    ];
  }

  function ritaOvergangsgranser() {
    overgangsMarkorer.clearLayers();
    if (!userState || !minHallplats || !hallplatsDataPerTur) return;

    const namn = normaliseraHallplatsNamn(minHallplats.namn);
    const malHallplatser = new Map();

    Object.values(hallplatsDataPerTur).forEach(tur => {
      if (String(tur.linje) !== '175') return;
      (tur.hallplatser || []).forEach(h => {
        if (normaliseraHallplatsNamn(h.namn) !== namn || !h.stop_id) return;
        if (!malHallplatser.has(String(h.stop_id))) {
          malHallplatser.set(String(h.stop_id), {
            stopId: String(h.stop_id),
            namn: h.namn,
            lat: Number(h.lat),
            lon: Number(h.lon)
          });
        }
      });
    });

    malHallplatser.forEach(mal => {
      const avstand = beraknaAvstand(
        userState.lat,
        userState.lng,
        mal.lat,
        mal.lon
      );
      const gangtidMinuter = Math.ceil(avstand / 80);
      const grans = beraknaOvergangsgransForHallplats(
        mal.stopId,
        gangtidMinuter,
        mal.lat,
        mal.lon,
        mal.namn
      );
      if (!grans) return;

      const tvarmarkering = skapaTvarmarkering(grans);
      if (!tvarmarkering) return;

      const tooltipText =
        'Gul grÃ¤ns mot ' + mal.namn +
        '<br>GÃ¥ngtid: ' + gangtidMinuter + ' min' +
        '<br>GrÃ¤ns: ' + grans.gransMinuter + ' min fÃ¶re avgÃ¥ng' +
        '<br>' + grans.foregaendeHallplats + ' â†’ ' + grans.nastaHallplats;

      // MÃ¶rk ytterkant gÃ¶r markeringen synlig mot bÃ¥de karta och busslinje.
      L.polyline(tvarmarkering, {
        color: '#765400',
        weight: 10,
        opacity: 1,
        lineCap: 'round',
        interactive: false
      }).addTo(overgangsMarkorer);

      L.polyline(tvarmarkering, {
        color: '#ffd43b',
        weight: 6,
        opacity: 1,
        lineCap: 'round'
      })
        .bindTooltip(tooltipText)
        .addTo(overgangsMarkorer);

      L.circleMarker([grans.lat, grans.lon], {
        radius: 4,
        color: '#765400',
        weight: 2,
        fillColor: '#fff3a6',
        fillOpacity: 1
      })
        .bindTooltip(tooltipText)
        .addTo(overgangsMarkorer);
    });
  }

  const MIN_AVSTAND_EFTER_HALLPLATS = 50;

  function langdPaTurMeter(hallplatser) {
    let langd = 0;
    for (let i = 1; i < hallplatser.length; i++) {
      const a = hallplatser[i - 1];
      const b = hallplatser[i];
      langd += beraknaAvstand(
        Number(a.lat), Number(a.lon),
        Number(b.lat), Number(b.lon)
      );
    }
    return Number.isFinite(langd) && langd > 0 ? langd : null;
  }

  function framstegLangsTur(position, start, slut) {
    const positionLon = position.lng !== undefined ? position.lng : position.lon;
    const avstandStart = beraknaAvstand(
      Number(position.lat), Number(positionLon),
      Number(start.lat), Number(start.lon)
    );
    const avstandSlut = beraknaAvstand(
      Number(position.lat), Number(positionLon),
      Number(slut.lat), Number(slut.lon)
    );
    const total = avstandStart + avstandSlut;
    if (!Number.isFinite(total) || total < 20) return null;
    return avstandStart / total;
  }

  function vinkelMellan(a, b) {
    return Math.abs(((a - b + 540) % 360) - 180);
  }

  function riktningFranHallplats(position, hallplats) {
    const lat1 = position.lat * Math.PI / 180;
    const lat2 = hallplats.lat * Math.PI / 180;
    const dLon = (hallplats.lon - position.lng) * Math.PI / 180;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function uppdateraBussstatusVidHallplats(key, tripId, lat, lng, bearing) {
    const tur = hallplatsDataPerTur[tripId];
    const hallplats = hittaHallplatsForTur(tur);
    if (!hallplats || !tur.hallplatser || tur.hallplatser.length < 2) {
      return { blinkklass: '' };
    }

    const start = tur.hallplatser[0];
    const slut = tur.hallplatser[tur.hallplatser.length - 1];
    const bussPosition = { lat: lat, lng: lng };
    const avstand = beraknaAvstand(lat, lng, Number(hallplats.lat), Number(hallplats.lon));
    const historik = bussHistorik[key] || [];
    const foregaende = historik.length >= 2 ? historik[historik.length - 2] : null;
    const foregaendeAvstand = foregaende && Number.isFinite(foregaende.avstand)
      ? foregaende.avstand
      : (foregaende ? beraknaAvstand(foregaende.lat, foregaende.lng, Number(hallplats.lat), Number(hallplats.lon)) : null);

    const hallplatsProgress = framstegLangsTur(hallplats, start, slut);
    const bussProgress = framstegLangsTur(bussPosition, start, slut);
    const turLangdMeter = langdPaTurMeter(tur.hallplatser);

    if (
      hallplatsProgress === null ||
      bussProgress === null ||
      turLangdMeter === null
    ) {
      return { blinkklass: '' };
    }

    // Ã–versÃ¤tt skillnaden i fÃ¤rdframsteg till ett ungefÃ¤rligt avstÃ¥nd i meter.
    const skillnadLangsTurMeter =
      (bussProgress - hallplatsProgress) * turLangdMeter;

    if (!bussFramme[key]) {
      bussFramme[key] = {
        antalStillastaende: 0,
        vidHallplats: false
      };
    }
    const pulseState = bussFramme[key];
    const rorelse = foregaende
      ? beraknaAvstand(foregaende.lat, foregaende.lng, lat, lng)
      : null;

    // Pulseringen aktiveras fÃ¶rst nÃ¤r bussen faktiskt stÃ¥r stilla vid hÃ¥llplatsen.
    if (avstand <= 35 && !pulseState.vidHallplats) {
      if (rorelse !== null && rorelse <= 3) pulseState.antalStillastaende++;
      else pulseState.antalStillastaende = 0;
      if (pulseState.antalStillastaende >= 2) pulseState.vidHallplats = true;
    } else if (avstand > 35 && !pulseState.vidHallplats) {
      pulseState.antalStillastaende = 0;
    }

    if (
      pulseState.vidHallplats &&
      rorelse !== null &&
      rorelse >= 5 &&
      foregaendeAvstand !== null &&
      avstand > foregaendeAvstand + 2
    ) {
      pulseState.vidHallplats = false;
      pulseState.antalStillastaende = 0;
    }

    // Separat passage-state: pulsering och toning pÃ¥verkar inte varandra.
    if (!bussPassageState[key]) {
      bussPassageState[key] = { bortRakningar: 0 };
    }
    const passage = bussPassageState[key];
    const efterHallplats = skillnadLangsTurMeter >= MIN_AVSTAND_EFTER_HALLPLATS;
    const foreHallplats = skillnadLangsTurMeter <= -MIN_AVSTAND_EFTER_HALLPLATS;

    if (avstand <= 40) {
      bussTonarUt[key] = false;
      passage.bortRakningar = 0;
    } else if (foreHallplats) {
      // Bussen Ã¤r fortfarande fÃ¶re hÃ¥llplatsen, Ã¤ven om avstÃ¥ndet Ã¶kar vid en terminal.
      bussTonarUt[key] = false;
      passage.bortRakningar = 0;
    } else if (efterHallplats) {
      if (foregaendeAvstand !== null && avstand > foregaendeAvstand + 4) {
        passage.bortRakningar++;
      } else if (foregaendeAvstand !== null && avstand < foregaendeAvstand - 4) {
        passage.bortRakningar = 0;
      }

      // Vid appstart kan bussens GTFS-riktning avgÃ¶ra att den redan Ã¤r pÃ¥ vÃ¤g bort.
      const heading = Number(bearing);
      const headingFinns = Number.isFinite(heading) && heading >= 0 && heading <= 360;
      const bearingTillHallplats = riktningFranHallplats(bussPosition, {
        lat: Number(hallplats.lat),
        lon: Number(hallplats.lon)
      });
      const korFranHallplats = headingFinns &&
        vinkelMellan(heading, bearingTillHallplats) > 110;

      if (passage.bortRakningar >= 2 || (!foregaende && korFranHallplats)) {
        bussTonarUt[key] = true;
      }
    }

    return {
      blinkklass: pulseState.vidHallplats && avstand <= 35
        ? ' buss-vid-hallplats'
        : ''
    };
  }

  function ritaLinjestrackningForValdDestination() {
    if (!linje175RuttData) return;

    routeLayer.clearLayers();

    const alternativ = {
      'Barkarby Ã¶vre': {
        shapeId: '1014010000736916843',
        color: '#3cb44b'
      },
      'Akalla': {
        shapeId: '1014010000736916708',
        color: '#f58231'
      }
    };

    let rutter;

    if (valdDestination && alternativ[valdDestination]) {
      rutter = [alternativ[valdDestination]];
    } else {
      rutter = [
        { shapeId: '1014010000736916843', color: '#3cb44b' },
        { shapeId: '1014010000736916708', color: '#f58231' }
      ];
    }

    rutter.forEach(function(rutt) {
      const points = linje175RuttData.shapes[rutt.shapeId];

      if (!Array.isArray(points) || points.length < 2) return;

      const latlngs = points.map(function(point) {
        return [
          Number(point.lat),
          Number(point.lon)
        ];
      });

      L.polyline(latlngs, {
        color: rutt.color,
        weight: 4,
        opacity: 0.9,
        interactive: false
      }).addTo(routeLayer);
    });
  }

  function laddaOchRitaRutter() {
    fetch(
      'https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=linje175'
    )
      .then(response => {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function(data) {
        try {
          if (!data || !data.shapes || !data.directions) {
            throw new Error('Ruttdata saknas eller har fel format.');
          }

          linje175RuttData = data;

          console.log('Ruttdata hÃ¤mtad:', Object.keys(data.shapes).length, 'rutter');

          ritaLinjestrackningForValdDestination();

        } catch (error) {
          console.error('Fel vid ritning av rutter:', error);
        }
      })
      .catch(function(error) {
        console.error('Kunde inte hÃ¤mta ruttdata:', error);
      });
  }

  function laddaHallplatsData() {
    fetch(
      'https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=hallplatsdata'
    )
      .then(response => {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function(result) {
        hallplatsDataPerTur = result || {};
        window.hallplatsDataPerTur = hallplatsDataPerTur;

        console.log(
          'HÃ¥llplatsdata hÃ¤mtad:',
          Object.keys(hallplatsDataPerTur).length,
          'turer'
        );

        byggHallplatsIndex();
        beraknaGangvagTillDestination();
        uppdateraMinHallplats(userState);
        ritaOvergangsgranser();
        visaSenasteBussData();
      })
      .catch(function(error) {
        console.error('Kunde inte ladda hÃ¥llplatsdata:', error);
      });
  }

  // ============================================================
  // DESTINATIONSBASERAD GÃ…NGVÃ„G TILL BUSSHÃ…LLPLATS
  // ============================================================

  let valdDestination = '';
  let valdGangvagsHallplats = null;
  let gangvagsBerakningPagar = false;
  let gangvagsBegaranId = 0;
  let gangvagsAlternativ = [];

  const destinationWalkingLayer = L.layerGroup().addTo(map);

  // DestinationsvÃ¤ljare och informationsruta
  const destinationsKontroll = L.control({ position: 'topleft' });

  destinationsKontroll.onAdd = function() {
    const div = L.DomUtil.create('div', 'leaflet-bar');

    div.style.background = '#fff';
    div.style.padding = '10px';
    div.style.borderRadius = '6px';
    div.style.minWidth = '190px';
    div.style.boxShadow = '0 1px 5px rgba(0,0,0,0.35)';

    div.innerHTML = `
      <select id="valdDestinationSelect"
        style="width:100%; padding:7px; font-size:14px;">
        <option value="" disabled selected hidden>VÃ¤lj destination</option>
        <option value="Barkarby Ã¶vre">Barkarby Ã¶vre</option>
        <option value="Akalla">Akalla</option>
      </select>

      <div id="gangvagsInformation"
        style="font-size:13px; margin-top:8px; line-height:1.4;">
      </div>
    `;

    L.DomEvent.disableClickPropagation(div);
    L.DomEvent.disableScrollPropagation(div);

    return div;
  };

  destinationsKontroll.addTo(map);

  // Normaliserar hÃ¥llplatsnamn infÃ¶r jÃ¤mfÃ¶relser.
  function normaliseraDestinationsnamn(namn) {
    return String(namn || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  // Bygger listan Ã¶ver hÃ¥llplatser dÃ¤r en buss gÃ¥r vidare till den valda destinationen.
  function byggGangvagsAlternativ(destination) {
    const aktivaLinjer = new Set(tillatnaLinjer.map(String));
    const direkta = new Map();
    const alla = new Map();

    Object.values(hallplatsDataPerTur || {}).forEach(function(tur) {
      if (!aktivaLinjer.has(String(tur.linje))) return;

      const hallplatser = tur.hallplatser || [];

      hallplatser.forEach(function(h, index) {
        if (!h.stop_id ||
            !Number.isFinite(Number(h.lat)) ||
            !Number.isFinite(Number(h.lon))) return;

        const stop = {
          stop_id: String(h.stop_id),
          namn: String(h.namn || ''),
          lat: Number(h.lat),
          lon: Number(h.lon)
        };

        if (!alla.has(stop.stop_id)) {
          alla.set(stop.stop_id, stop);
        }
      });

      const destinationsIndex = hallplatser.findIndex(function(h) {
        return normaliseraDestinationsnamn(h.namn) ===
          normaliseraDestinationsnamn(destination);
      });

      if (destinationsIndex <= 0) return;

      // Endast hÃ¥llplatser fÃ¶re destinationen Ã¤r aktuella som pÃ¥stigningshÃ¥llplatser.
      hallplatser.slice(0, destinationsIndex).forEach(function(h) {
        if (!h.stop_id ||
            !Number.isFinite(Number(h.lat)) ||
            !Number.isFinite(Number(h.lon))) return;

        const stopId = String(h.stop_id);

        if (!direkta.has(stopId)) {
          direkta.set(stopId, {
            stop_id: stopId,
            namn: String(h.namn || ''),
            lat: Number(h.lat),
            lon: Number(h.lon),
            forDestination: true
          });
        }
      });
    });

    // AnvÃ¤nd alltid samtliga hÃ¥llplatser med aktiv busstrafik. Valet baseras enbart pÃ¥ faktisk gÃ¥ngvÃ¤g.
    return Array.from(alla.values()).map(function(stop) {
      stop.forDestination = false;
      return stop;
    });
  }

  // Visar information i destinationsrutan.
  function visaGangvagsInformation(text) {
    const element = document.getElementById('gangvagsInformation');

    if (element) {
      element.textContent = text;
    }
  }

  // Startar berÃ¤kningen nÃ¤r destination, GPS och hÃ¥llplatsdata finns.
function beraknaGangvagTillDestination() {
  console.log('GÃ¥ngvÃ¤gsdiagnos:', {
    valdDestination: valdDestination,
    userState: userState,
    hallplatsDataFinns: !!hallplatsDataPerTur,
    gangvagsBerakningPagar: gangvagsBerakningPagar,
    valdGangvagsHallplats: valdGangvagsHallplats
  });

  if (!valdDestination ||
      !userState ||
      !hallplatsDataPerTur ||
      gangvagsBerakningPagar ||
      valdGangvagsHallplats) {
    return;
  }

  const alternativ = byggGangvagsAlternativ(valdDestination);

  if (alternativ.length === 0) {
    visaGangvagsInformation('Hittade inga busshÃ¥llplatser.');
    return;
  }

  gangvagsAlternativ = alternativ;
  gangvagsBerakningPagar = true;

  const begaranId = ++gangvagsBegaranId;

  visaGangvagsInformation('BerÃ¤knar nÃ¤rmaste hÃ¥llplats â€¦');

  const data = {
    origin: {
      lat: userState.lat,
      lon: userState.lng
    },
    stops: alternativ
  };

  const url =
    'https://script.google.com/macros/s/AKfycbwmM_CMfawEYoHIvudLdKuwEu5xNVG0WXXLfBmGUwb_ljY41_Vh3nRGNUn58PVW54KMSw/exec?api=gangvag&data=' +
    encodeURIComponent(JSON.stringify(data));

  fetch(url)
    .then(response => {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      return response.json();
    })
    .then(function(result) {
      if (begaranId !== gangvagsBegaranId) return;

      gangvagsBerakningPagar = false;

      if (!result) {
        visaGangvagsInformation('Ingen gÃ¥ngvÃ¤g hittades.');
        return;
      }

      valdGangvagsHallplats = result;

      destinationWalkingLayer.clearLayers();

      const latlngs = result.koordinater.map(function(coord) {
        return [coord[1], coord[0]];
      });

      const ganglinje = L.polyline(latlngs, {
        color: '#1677ff',
        weight: 5,
        opacity: 0.9
      }).addTo(destinationWalkingLayer);

      const valdHallplats = gangvagsAlternativ.find(function(stop) {
        return stop.stop_id === String(result.stop_id);
      });

      if (valdHallplats) {
        L.circleMarker(
          [valdHallplats.lat, valdHallplats.lon],
          {
            radius: 8,
            color: '#fff',
            weight: 2,
            fillColor: '#1677ff',
            fillOpacity: 1
          }
        )
        .bindPopup(valdHallplats.namn)
        .addTo(destinationWalkingLayer);
      }

      const avstand = Math.round(result.avstand);
      const minuter = Math.ceil(result.tid / 60);

      let information = valdHallplats
        ? valdHallplats.namn + ' â€“ ' + avstand + ' m, cirka ' + minuter + ' minuters promenad.'
        : avstand + ' m, cirka ' + minuter + ' minuters promenad.';

      visaGangvagsInformation(information);

      if (latlngs.length > 0) {
        map.fitBounds(ganglinje.getBounds(), {
          padding: [35, 35]
        });
      }
    })
    .catch(function(error) {
      if (begaranId !== gangvagsBegaranId) return;

      gangvagsBerakningPagar = false;

      console.error('Kunde inte berÃ¤kna gÃ¥ngvÃ¤gen:', error);

      visaGangvagsInformation(
        error && error.message
          ? error.message
          : 'Kunde inte berÃ¤kna gÃ¥ngvÃ¤gen.'
      );
    });
  }

  // AnvÃ¤ndarens val av destination.
  document.addEventListener('change', function(event) {
    if (event.target.id !== 'valdDestinationSelect') return;

    valdDestination = event.target.value;
    ritaLinjestrackningForValdDestination();

    // Ett nytt destinationsval tillÃ¥ter en ny berÃ¤kning.
    gangvagsBegaranId++;
    gangvagsBerakningPagar = false;
    valdGangvagsHallplats = null;

    destinationWalkingLayer.clearLayers();

    visaGangvagsInformation('');

    beraknaGangvagTillDestination();
  });    

  document.addEventListener('DOMContentLoaded', laddaLinjeUppslag);
  document.addEventListener('DOMContentLoaded', laddaAvgangsData);
  document.addEventListener('DOMContentLoaded', laddaHallplatsData);
  document.addEventListener('DOMContentLoaded', laddaOchRitaRutter);
