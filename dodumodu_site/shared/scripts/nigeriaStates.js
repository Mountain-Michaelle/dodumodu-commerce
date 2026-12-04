// The 36 states and the FCT, as the order form lists them. One list, read by the build (the <option>s printed into every published
// page) and by the tests; the BACKEND owns every decision about a state (pay-on-delivery eligibility in codPolicyService, delivery
// responsibility in deliveryService), so nothing here says which state may do what. A state's value is what is stored on the order.
//
// The FCT keeps the value "Abuja": it is what the form has always stored, what the pay-on-delivery list and every earlier order use,
// and the backend folds "Abuja", "FCT" and "Federal Capital Territory" into one place (nigeriaStates.ts).
export const NIGERIA_STATES = [
  "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Cross River", "Delta", "Ebonyi", "Edo",
  "Ekiti", "Enugu", "Gombe", "Imo", "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger",
  "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara",
].concat("Abuja").sort((a, b) => a.localeCompare(b));

/** What the dropdown shows for a stored value: the FCT is "Abuja (FCT)" so nobody hunts for it under F. */
export const stateLabel = (value) => (value === "Abuja" ? "Abuja (FCT)" : value);
