"""Classify messy Calibre tags / titles into clean architectural library wings.

Noisy provenance tags (``Source: Humble Bundle``, ``src: ...``) are ignored for
genre matching but are preserved verbatim in ``book.tags`` by the loader so the
frontend can still search and filter on them.
"""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Wing:
    id: str
    name: str
    accent: str
    keywords: tuple[str, ...]


# Order matters: earlier wings win tie-breaks (e.g. "Science Fiction" beats
# "Science", "Historical Fiction" beats "History", "Debugging Teams"-style
# software+management books land in Software & Engineering).
WINGS: tuple[Wing, ...] = (
    Wing(
        "scifi-fantasy",
        "Sci-Fi & Fantasy",
        "#6366f1",
        (
            "science fiction", "sci-fi", "scifi", "sci fi", "fantasy", "epic fantasy",
            "high fantasy", "urban fantasy", "space opera", "cyberpunk", "dystopia",
            "dystopian", "post-apocalyptic", "apocalyptic", "time travel", "aliens",
            "dragons", "magic", "wizard", "witch", "supernatural", "horror",
            "steampunk", "alternate history", "tolkien", "asimov", "le guin",
            "philip k dick", "frank herbert", "stephen king", "neal stephenson",
        ),
    ),
    Wing(
        "fiction-literature",
        "Fiction & Literature",
        "#ef4444",
        (
            "fiction", "novel", "novels", "literature", "literary", "literary fiction",
            "classics", "classic literature", "classic", "poetry", "poems", "poet",
            "drama", "plays", "playwright", "short stories", "stories", "prose",
            "magical realism", "historical fiction", "mystery", "thriller", "crime",
            "detective", "noir", "romance", "adventure", "writing", "authorship",
            "essays", "letters", "mythology", "myth", "folklore", "fable", "fables",
            "shakespeare", "dickens", "tolstoy", "dostoevsky", "hemingway",
            "jane austen", "mark twain", "virginia woolf", "james joyce",
        ),
    ),
    Wing(
        "software-engineering",
        "Software & Engineering",
        "#3b82f6",
        (
            "software", "software engineering", "programming", "coding", "code",
            "developer", "developers", "engineering", "computer", "computers",
            "computer science", "algorithms", "algorithm", "data structures",
            "python", "javascript", "typescript", "java", "rust", "golang",
            "c++", "c#", "ruby", "swift", "kotlin", "linux", "unix", "shell",
            "devops", "kubernetes", "docker", "database", "databases", "sql",
            "api", "apis", "web development", "frontend", "backend", "full stack",
            "machine learning", "deep learning", "artificial intelligence", "ai",
            "neural networks", "data science", "clean code", "refactoring",
            "git", "testing", "microservices", "systems design", "distributed systems",
            "hacking", "cybersecurity", "cryptography", "agile", "scrum",
            "software architecture", "compiler", "compilers", "networking",
            "open source", "web", "react", "node", "aws", "cloud",
        ),
    ),
    Wing(
        "biography-memoir",
        "Biography & Memoir",
        "#f97316",
        (
            "biography", "biographies", "biographical", "autobiography",
            "autobiographies", "autobiographical", "memoir", "memoirs", "life story",
            "lives", "biog", "diaries", "diary", "journal", "journals",
            "correspondence", "oral history",
        ),
    ),
    Wing(
        "psychology-mind",
        "Psychology & Mind",
        "#ec4899",
        (
            "psychology", "psychological", "psychiatry", "mind", "brain", "behavior",
            "behaviour", "behavioral", "behavioural", "cognitive", "cognition",
            "emotion", "emotions", "emotional", "mental", "mental health", "therapy",
            "psychotherapy", "psychoanalysis", "trauma", "anxiety", "depression",
            "consciousness", "personality", "freud", "jung", "decision making",
            "thinking", "perception", "social psychology",
        ),
    ),
    Wing(
        "self-mastery",
        "Productivity & Craft",
        "#eab308",
        (
            "productivity", "habits", "habit", "self-help", "self help",
            "self-improvement", "self improvement", "personal development",
            "discipline", "focus", "time management", "motivation", "mindset",
            "mindfulness", "meditation", "success", "goals", "willpower",
            "procrastination", "learning", "study", "memory", "mastery",
            "deep work", "minimalism", "essentialism", "stoicism", "stoic",
            "resilience", "grit", "confidence", "communication", "public speaking",
        ),
    ),
    Wing(
        "design-craft",
        "Design & Craft",
        "#14b8a6",
        (
            "design", "designer", "art", "arts", "artist", "drawing", "painting",
            "photography", "architecture", "typography", "graphic design", "graphics",
            "craft", "crafts", "woodworking", "diy", "making", "creativity",
            "creative", "music", "musician", "film", "filmmaking", "cinema", "movies",
            "fashion", "interior design", "gardening", "illustration", "comics",
            "graphic novel", "sculpture", "aesthetics", "ux", "ui",
        ),
    ),
    Wing(
        "finance-economics",
        "Finance & Economics",
        "#f59e0b",
        (
            "finance", "financial", "economics", "economy", "economist", "investing",
            "investment", "investments", "money", "banking", "banks", "markets",
            "trading", "stocks", "stock market", "wealth", "capitalism", "accounting",
            "cryptocurrency", "bitcoin", "crypto", "fiscal", "monetary", "wall street",
            "personal finance", "retirement", "portfolio", "value investing",
        ),
    ),
    Wing(
        "business-strategy",
        "Business & Strategy",
        "#0ea5e9",
        (
            "business", "strategy", "strategic", "management", "manager", "leadership",
            "leader", "startup", "startups", "entrepreneur", "entrepreneurship",
            "marketing", "sales", "negotiation", "innovation", "organization",
            "corporate", "ceo", "product management", "consulting", "operations",
            "branding", "brand", "customer", "customers", "growth", "hiring",
            "teams", "teamwork", "workplace", "career", "executive",
        ),
    ),
    Wing(
        "history-geopolitics",
        "History & Geopolitics",
        "#b45309",
        (
            "history", "historical", "war", "warfare", "military", "geopolitics",
            "politics", "political", "empire", "empires", "ancient", "medieval",
            "revolution", "civilization", "civilizations", "world war", "cold war",
            "diplomacy", "government", "archaeology", "holocaust", "soviet",
            "colonialism", "imperialism", "nationalism", "democracy", "dictatorship",
            "kings", "queens", "monarchy", "churchill", "napoleon", "rome",
            "roman", "greece", "greek", "egypt", "viking", "vikings",
        ),
    ),
    Wing(
        "philosophy-ideas",
        "Philosophy & Ideas",
        "#8b5cf6",
        (
            "philosophy", "philosophical", "philosopher", "ethics", "ethical",
            "existentialism", "existential", "logic", "logical", "metaphysics",
            "epistemology", "ideas", "religion", "religious", "theology",
            "spirituality", "spiritual", "buddhism", "taoism", "zen", "critical thinking",
            "wisdom", "nietzsche", "plato", "aristotle", "kant", "seneca",
            "marcus aurelius", "camus", "sartre", "descartes", "hume", "locke",
            "rousseau", "confucius", "atheism", "god", "faith", "meaning",
        ),
    ),
    Wing(
        "science-nature",
        "Science & Nature",
        "#22c55e",
        (
            "science", "scientific", "physics", "chemistry", "biology", "evolution",
            "evolutionary", "genetics", "dna", "astronomy", "cosmology", "universe",
            "space exploration", "mathematics", "math", "mathematical", "statistics",
            "nature", "environment", "environmental", "climate", "ecology", "animals",
            "plants", "ocean", "geology", "quantum", "relativity", "medicine",
            "neuroscience", "energy", "engineering", "technology", "innovation",
            "darwin", "einstein", "feynman", "hawking", "sagan", "birds", "trees",
            "forests", "wildlife", "dinosaurs",
        ),
    ),
    Wing(
        "travel-culture",
        "Travel & Culture",
        "#84cc16",
        (
            "travel", "culture", "cultural", "anthropology", "sociology", "food",
            "cooking", "cuisine", "cookbook", "wine", "coffee", "tea", "cities",
            "urban", "sports", "outdoors", "hiking", "mountaineering", "exploration",
            "explorer", "language", "languages", "linguistics", "japan", "japanese",
            "china", "chinese", "india", "africa", "latin america", "middle east",
            "europe", "asia", "anthropological", "society", "traditions", "folk",
        ),
    ),
    Wing(
        "general-collection",
        "General Collection",
        "#94a3b8",
        (),
    ),
)

WING_BY_ID: dict[str, Wing] = {w.id: w for w in WINGS}
GENERAL_WING = WING_BY_ID["general-collection"]

# Provenance / noise tags that must not drive genre classification.
_NOISE_RE = re.compile(r"^(source|src|origin|provider|bundle)\s*[:\-]", re.IGNORECASE)
_URL_RE = re.compile(r"^(https?://|www\.)", re.IGNORECASE)


def is_noise_tag(tag: str) -> bool:
    tag = tag.strip()
    return bool(_NOISE_RE.match(tag) or _URL_RE.match(tag))


def clean_tags(tags: list[str] | tuple[str, ...]) -> list[str]:
    """Tags usable for genre matching (noise stripped, originals preserved elsewhere)."""
    return [t.strip() for t in tags if t and t.strip() and not is_noise_tag(t)]


def _contains_phrase(text: str, phrase: str) -> bool:
    """Word-boundary phrase match on already-lowercased text."""
    return re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", text) is not None


def classify(tags: list[str] | tuple[str, ...], title: str = "", authors: list[str] | None = None) -> Wing:
    """Return the best wing for a book based on cleaned tags + title keywords."""
    usable = [t.lower() for t in clean_tags(tags)]
    title_l = (title or "").lower()
    author_l = " ".join(authors or []).lower()

    best: Wing | None = None
    best_score = 0.0
    for wing in WINGS:
        if not wing.keywords:
            continue
        score = 0.0
        for kw in wing.keywords:
            for tag in usable:
                if _contains_phrase(tag, kw):
                    score += 3.0
                    if tag == kw:
                        score += 4.0  # exact genre tag is a very strong signal
                    break
            if _contains_phrase(title_l, kw):
                score += 1.5
            if author_l and _contains_phrase(author_l, kw):
                score += 2.0
        if score > best_score:
            best_score = score
            best = wing
    return best or GENERAL_WING


def wing_counts(wing_ids: list[str]) -> list[dict]:
    """Wing metadata with counts, in canonical wing order, omitting empty wings."""
    counts: dict[str, int] = {}
    for wid in wing_ids:
        counts[wid] = counts.get(wid, 0) + 1
    return [
        {"id": w.id, "name": w.name, "count": counts[w.id], "accent": w.accent}
        for w in WINGS
        if counts.get(w.id, 0) > 0
    ]