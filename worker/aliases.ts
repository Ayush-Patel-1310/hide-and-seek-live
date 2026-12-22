// Curated Indian film characters, heroes and villains. Unique per room.
export const ALIASES = [
  "Bahubali", "Gabbar", "Mogambo", "Raavan", "Kattappa", "Circuit", "Munna Bhai", "Rocky", "Sultan", "Don",
  "Daya", "Chulbul", "Khilji", "Pushpa", "Kabir", "Bhallaladeva", "Shakaal", "Crime Master Gogo", "Jai", "Veeru",
  "Basanti", "Thakur", "Kancha Cheena", "Sardar Khan", "Faizal", "Babu Bhaiya", "Raju", "Shyam", "Rancho",
  "Virus", "Chatur", "Singham", "Bajirao", "Mastani", "Devdas", "Chandramukhi", "Paro",
  "Bunty", "Babli", "Dhoni", "Sanju", "Rustom", "Tiger", "Pathaan", "Jawan", "Vikram", "Rolex", "Leo",
  "KGF Garuda", "Adheera", "Bheem", "Ram Raju", "Kalki", "Shivagami", "Devasena", "Baazigar", "Krrish",
  "Jadoo", "Mr India", "Arjun Reddy", "Kabir Singh", "Bhuvan", "Bulla", "Ghajini", "Lucky", "Golmaal Gopal",
] as const;

export function pickAlias(taken: Set<string>): string {
  const free = ALIASES.filter((a) => !taken.has(a));
  if (free.length > 0) return free[Math.floor(Math.random() * free.length)];
  // List exhausted: suffix a base name with a two-digit number until unique.
  for (let i = 0; i < 1000; i++) {
    const base = ALIASES[Math.floor(Math.random() * ALIASES.length)];
    const name = `${base}_${String(Math.floor(Math.random() * 100)).padStart(2, "0")}`;
    if (!taken.has(name)) return name;
  }
  return `Player_${crypto.randomUUID().slice(0, 6)}`;
}
