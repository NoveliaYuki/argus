const logo = document.querySelector('#logo-slot .mascot');
if (!logo || !window.MascotOutfits) return { logo: !!logo };
const info = window.MascotOutfits.info(logo);
return {
  outfit: info && info.outfit,
  props: Array.from(document.querySelectorAll('#logo-slot .mo-btn')).map((b) => b.dataset.prop),
  prop: info && info.prop,
  drink: info && info.drink ? info.drink.sipping : null,
  hash: location.hash,
};
