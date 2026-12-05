"""A rich, deterministic demo library (180 books) for local runs and CI.

Used when DEMO_MODE=auto and no real Calibre ``metadata.db`` is present, or
when DEMO_MODE is explicitly enabled. Every book gets a procedural editorial
cover so the 3D scene looks genuinely great without any external assets.
"""

from __future__ import annotations

import hashlib
import random
from datetime import datetime, timezone

from . import classifier
from .calibre import Book, BookIndex, Catalog
from .config import Settings
from .covers import PER_ATLAS, CoverStore, fallback_color

# (title, authors, year, extra tags, series, series index)
_DEMO_DATA: dict[str, list[tuple]] = {
    "software-engineering": [
        ("The Pragmatic Programmer", ("Andrew Hunt", "David Thomas"), 1999, ("Programming", "Software Craftsmanship"), None, None),
        ("Clean Code", ("Robert C. Martin",), 2008, ("Programming", "Best Practices"), None, None),
        ("Designing Data-Intensive Applications", ("Martin Kleppmann",), 2017, ("Databases", "Distributed Systems"), None, None),
        ("The Mythical Man-Month", ("Frederick P. Brooks Jr.",), 1975, ("Software Engineering", "Management"), None, None),
        ("Debugging Teams", ("Brian W. Fitzpatrick", "Ben Collins-Sussman"), 2015, ("Software Engineering", "Management"), None, None),
        ("Structure and Interpretation of Computer Programs", ("Harold Abelson", "Gerald Jay Sussman"), 1985, ("Computer Science", "Programming"), None, None),
        ("The Phoenix Project", ("Gene Kim", "Kevin Behr", "George Spafford"), 2013, ("DevOps", "IT Operations"), None, None),
        ("Accelerate", ("Nicole Forsgren", "Jez Humble", "Gene Kim"), 2018, ("DevOps", "Metrics"), None, None),
        ("Fluent Python", ("Luciano Ramalho",), 2015, ("Python", "Programming"), None, None),
        ("The Rust Programming Language", ("Steve Klabnik", "Carol Nichols"), 2018, ("Rust", "Systems Programming"), None, None),
        ("Site Reliability Engineering", ("Betsy Beyer", "Chris Jones", "Jennifer Petoff"), 2016, ("DevOps", "Operations"), None, None),
        ("Code Complete", ("Steve McConnell",), 1993, ("Software Construction", "Programming"), None, None),
        ("A Philosophy of Software Design", ("John Ousterhout",), 2018, ("Software Design", "Programming"), None, None),
    ],
    "business-strategy": [
        ("Good to Great", ("Jim Collins",), 2001, ("Leadership", "Management"), None, None),
        ("The Lean Startup", ("Eric Ries",), 2011, ("Startups", "Innovation"), None, None),
        ("Zero to One", ("Peter Thiel", "Blake Masters"), 2014, ("Startups", "Strategy"), None, None),
        ("High Output Management", ("Andrew S. Grove",), 1983, ("Management", "Leadership"), None, None),
        ("The Innovator's Dilemma", ("Clayton M. Christensen",), 1997, ("Innovation", "Strategy"), None, None),
        ("Crossing the Chasm", ("Geoffrey A. Moore",), 1991, ("Marketing", "Technology"), None, None),
        ("Measure What Matters", ("John Doerr",), 2018, ("Goals", "Management"), None, None),
        ("The Hard Thing About Hard Things", ("Ben Horowitz",), 2014, ("Startups", "Leadership"), None, None),
        ("Blue Ocean Strategy", ("W. Chan Kim", "Renée Mauborgne"), 2005, ("Strategy", "Innovation"), None, None),
        ("Contagious: Why Things Catch On", ("Jonah Berger",), 2013, ("Marketing", "Word of Mouth"), None, None),
        ("The Effective Executive", ("Peter F. Drucker",), 1967, ("Management", "Productivity"), None, None),
        ("Radical Candor", ("Kim Scott",), 2017, ("Leadership", "Feedback"), None, None),
        ("Competitive Strategy", ("Michael E. Porter",), 1980, ("Strategy", "Markets"), None, None),
    ],
    "finance-economics": [
        ("The Intelligent Investor", ("Benjamin Graham",), 1949, ("Investing", "Value Investing"), None, None),
        ("A Random Walk Down Wall Street", ("Burton G. Malkiel",), 1973, ("Investing", "Markets"), None, None),
        ("The Wealth of Nations", ("Adam Smith",), 1976, ("Economics", "Classics"), None, None),
        ("Capital in the Twenty-First Century", ("Thomas Piketty",), 2013, ("Economics", "Inequality"), None, None),
        ("The Psychology of Money", ("Morgan Housel",), 2020, ("Personal Finance", "Behavior"), None, None),
        ("Freakonomics", ("Steven D. Levitt", "Stephen J. Dubner"), 2005, ("Economics", "Incentives"), None, None),
        ("The Big Short", ("Michael Lewis",), 2010, ("Finance", "Wall Street"), None, None),
        ("Security Analysis", ("Benjamin Graham", "David Dodd"), 1934, ("Investing", "Analysis"), None, None),
        ("Nudge", ("Richard H. Thaler", "Cass R. Sunstein"), 2008, ("Behavioral Economics", "Policy"), None, None),
        ("The Ascent of Money", ("Niall Ferguson",), 2008, ("Finance", "History"), None, None),
        ("Poor Economics", ("Abhijit V. Banerjee", "Esther Duflo"), 2011, ("Economics", "Development"), None, None),
        ("Against the Gods: The Remarkable Story of Risk", ("Peter L. Bernstein",), 1996, ("Risk", "Probability"), None, None),
        ("The Millionaire Next Door", ("Thomas J. Stanley", "William D. Danko"), 1996, ("Personal Finance", "Wealth"), None, None),
    ],
    "history-geopolitics": [
        ("The Guns of August", ("Barbara W. Tuchman",), 1962, ("World War I", "Military"), None, None),
        ("The Rise and Fall of the Third Reich", ("William L. Shirer",), 1960, ("World War II", "Germany"), None, None),
        ("SPQR: A History of Ancient Rome", ("Mary Beard",), 2015, ("Rome", "Ancient"), None, None),
        ("The Silk Roads", ("Peter Frankopan",), 2015, ("World History", "Trade"), None, None),
        ("Sapiens: A Brief History of Humankind", ("Yuval Noah Harari",), 2011, ("Anthropology", "Evolution"), None, None),
        ("The Cold War: A New History", ("John Lewis Gaddis",), 2005, ("Cold War", "Diplomacy"), None, None),
        ("The Face of Battle", ("John Keegan",), 1976, ("Warfare", "Military"), None, None),
        ("Postwar", ("Tony Judt",), 2005, ("Europe", "Politics"), None, None),
        ("The Making of the Atomic Bomb", ("Richard Rhodes",), 1986, ("World War II", "Science"), None, None),
        ("Genghis Khan and the Making of the Modern World", ("Jack Weatherford",), 2004, ("Mongol Empire", "Conquest"), None, None),
        ("The Origins of Political Order", ("Francis Fukuyama",), 2011, ("Politics", "State Formation"), None, None),
        ("Prisoners of Geography", ("Tim Marshall",), 2015, ("Geopolitics", "Maps"), None, None),
        ("A People's History of the United States", ("Howard Zinn",), 1980, ("United States", "Social History"), None, None),
    ],
    "philosophy-ideas": [
        ("Meditations", ("Marcus Aurelius",), 2002, ("Stoicism", "Ethics"), None, None),
        ("The Republic", ("Plato",), 2003, ("Philosophy", "Justice"), None, None),
        ("Nicomachean Ethics", ("Aristotle",), 2009, ("Ethics", "Virtue"), None, None),
        ("Thus Spoke Zarathustra", ("Friedrich Nietzsche",), 1961, ("Philosophy", "Existentialism"), None, None),
        ("The Myth of Sisyphus", ("Albert Camus",), 1942, ("Absurdism", "Existentialism"), None, None),
        ("Being and Time", ("Martin Heidegger",), 1927, ("Phenomenology", "Philosophy"), None, None),
        ("Critique of Pure Reason", ("Immanuel Kant",), 1998, ("Philosophy", "Metaphysics"), None, None),
        ("The Problems of Philosophy", ("Bertrand Russell",), 1997, ("Philosophy", "Logic"), None, None),
        ("Tao Te Ching", ("Laozi",), 1963, ("Taoism", "Spirituality"), None, None),
        ("The World's Religions", ("Huston Smith",), 1958, ("Religion", "Comparative"), None, None),
        ("Justice: What's the Right Thing to Do?", ("Michael J. Sandel",), 2009, ("Ethics", "Political Philosophy"), None, None),
        ("Gödel, Escher, Bach", ("Douglas R. Hofstadter",), 1979, ("Logic", "Cognitive Science", "Music"), None, None),
        ("The Consolations of Philosophy", ("Alain de Botton",), 2000, ("Philosophy", "Practical Wisdom"), None, None),
    ],
    "science-nature": [
        ("A Brief History of Time", ("Stephen Hawking",), 1988, ("Cosmology", "Physics"), None, None),
        ("Cosmos", ("Carl Sagan",), 1980, ("Astronomy", "Universe"), None, None),
        ("The Selfish Gene", ("Richard Dawkins",), 1976, ("Evolution", "Genetics"), None, None),
        ("On the Origin of Species", ("Charles Darwin",), 1964, ("Evolution", "Biology"), None, None),
        ("Silent Spring", ("Rachel Carson",), 1962, ("Environment", "Ecology"), None, None),
        ("The Sixth Extinction", ("Elizabeth Kolbert",), 2014, ("Extinction", "Climate"), None, None),
        ("The Feynman Lectures on Physics", ("Richard P. Feynman",), 1964, ("Physics", "Textbook"), None, None),
        ("The Double Helix", ("James D. Watson",), 1968, ("DNA", "Genetics"), None, None),
        ("Entangled Life", ("Merlin Sheldrake",), 2020, ("Fungi", "Biology"), None, None),
        ("The Order of Time", ("Carlo Rovelli",), 2017, ("Physics", "Time"), None, None),
        ("Braiding Sweetgrass", ("Robin Wall Kimmerer",), 2013, ("Botany", "Indigenous Wisdom"), None, None),
        ("The Gene: An Intimate History", ("Siddhartha Mukherjee",), 2016, ("Genetics", "Medicine"), None, None),
        ("The Hidden Life of Trees", ("Peter Wohlleben",), 2015, ("Forests", "Nature"), None, None),
    ],
    "psychology-mind": [
        ("Thinking, Fast and Slow", ("Daniel Kahneman",), 2011, ("Cognitive", "Decision Making"), None, None),
        ("The Man Who Mistook His Wife for a Hat", ("Oliver Sacks",), 1985, ("Neurology", "Case Studies"), None, None),
        ("Man's Search for Meaning", ("Viktor E. Frankl",), 1946, ("Psychotherapy", "Memoir"), None, None),
        ("Influence: The Psychology of Persuasion", ("Robert B. Cialdini",), 1984, ("Social Psychology", "Persuasion"), None, None),
        ("The Body Keeps the Score", ("Bessel van der Kolk",), 2014, ("Trauma", "Neuroscience"), None, None),
        ("Flow: The Psychology of Optimal Experience", ("Mihaly Csikszentmihalyi",), 1990, ("Happiness", "Focus"), None, None),
        ("Behave", ("Robert Sapolsky",), 2017, ("Behavior", "Neuroscience"), None, None),
        ("The Interpretation of Dreams", ("Sigmund Freud",), 1997, ("Psychoanalysis", "Dreams"), None, None),
        ("Memories, Dreams, Reflections", ("Carl G. Jung",), 1961, ("Autobiography", "Analytical Psychology"), None, None),
        ("Quiet: The Power of Introverts", ("Susan Cain",), 2012, ("Personality", "Temperament"), None, None),
        ("Phantoms in the Brain", ("V. S. Ramachandran", "Sandra Blakeslee"), 1998, ("Neuroscience", "Consciousness"), None, None),
        ("The Righteous Mind", ("Jonathan Haidt",), 2012, ("Moral Psychology", "Politics"), None, None),
        ("Descartes' Error", ("Antonio Damasio",), 1994, ("Emotion", "Neuroscience"), None, None),
    ],
    "biography-memoir": [
        ("Steve Jobs", ("Walter Isaacson",), 2011, ("Biography", "Technology"), None, None),
        ("The Diary of a Young Girl", ("Anne Frank",), 1947, ("Diaries", "World War II"), None, None),
        ("Long Walk to Freedom", ("Nelson Mandela",), 1994, ("Autobiography", "Politics"), None, None),
        ("The Autobiography of Malcolm X", ("Malcolm X", "Alex Haley"), 1965, ("Autobiography", "Civil Rights"), None, None),
        ("Born a Crime", ("Trevor Noah",), 2016, ("Memoir", "Comedy"), None, None),
        ("Educated", ("Tara Westover",), 2018, ("Memoir", "Family"), None, None),
        ("The Years", ("Annie Ernaux",), 2008, ("Memoir", "France"), None, None),
        ("Churchill: A Life", ("Martin Gilbert",), 1991, ("Biography", "Politics"), None, None),
        ("Einstein: His Life and Universe", ("Walter Isaacson",), 2007, ("Biography", "Physics"), None, None),
        ("The Power Broker", ("Robert A. Caro",), 1974, ("Biography", "New York"), None, None),
        ("Personal History", ("Katharine Graham",), 1997, ("Memoir", "Journalism"), None, None),
        ("A Moveable Feast", ("Ernest Hemingway",), 1964, ("Memoir", "Paris"), None, None),
        ("The Year of Magical Thinking", ("Joan Didion",), 2005, ("Memoir", "Grief"), None, None),
    ],
    "fiction-literature": [
        ("One Hundred Years of Solitude", ("Gabriel García Márquez",), 1967, ("Magical Realism", "Novel"), None, None),
        ("Beloved", ("Toni Morrison",), 1987, ("Novel", "American Literature"), None, None),
        ("Mrs Dalloway", ("Virginia Woolf",), 1925, ("Modernism", "Novel"), None, None),
        ("The Great Gatsby", ("F. Scott Fitzgerald",), 1925, ("Classic", "Novel"), None, None),
        ("Pride and Prejudice", ("Jane Austen",), 1972, ("Classic", "Romance"), None, None),
        ("The Remains of the Day", ("Kazuo Ishiguro",), 1989, ("Novel", "Booker Prize"), None, None),
        ("The Name of the Rose", ("Umberto Eco",), 1980, ("Historical Fiction", "Mystery"), None, None),
        ("Middlemarch", ("George Eliot",), 1994, ("Classic", "Victorian"), None, None),
        ("The Master and Margarita", ("Mikhail Bulgakov",), 1967, ("Satire", "Novel"), None, None),
        ("Things Fall Apart", ("Chinua Achebe",), 1958, ("Novel", "Nigeria"), None, None),
        ("The Secret History", ("Donna Tartt",), 1992, ("Novel", "Dark Academia"), None, None),
        ("Klara and the Sun", ("Kazuo Ishiguro",), 2021, ("Novel", "Artificial Intelligence"), None, None),
        ("Collected Poems", ("W. B. Yeats",), 1933, ("Poetry", "Irish Literature"), None, None),
    ],
    "scifi-fantasy": [
        ("Dune", ("Frank Herbert",), 1965, ("Space Opera", "Science Fiction"), "Dune Chronicles", 1),
        ("The Left Hand of Darkness", ("Ursula K. Le Guin",), 1969, ("Science Fiction", "Gender"), "Hainish Cycle", 4),
        ("Neuromancer", ("William Gibson",), 1984, ("Cyberpunk", "Science Fiction"), "Sprawl Trilogy", 1),
        ("The Hobbit", ("J. R. R. Tolkien",), 1937, ("Fantasy", "Adventure"), "Middle-earth", 1),
        ("The Fellowship of the Ring", ("J. R. R. Tolkien",), 1954, ("Epic Fantasy", "Fantasy"), "The Lord of the Rings", 1),
        ("A Game of Thrones", ("George R. R. Martin",), 1996, ("Epic Fantasy", "Political Intrigue"), "A Song of Ice and Fire", 1),
        ("The Name of the Wind", ("Patrick Rothfuss",), 2007, ("Epic Fantasy", "Magic"), "The Kingkiller Chronicle", 1),
        ("Foundation", ("Isaac Asimov",), 1951, ("Science Fiction", "Galactic Empire"), "Foundation", 1),
        ("Leviathan Wakes", ("James S. A. Corey",), 2011, ("Space Opera", "Science Fiction"), "The Expanse", 1),
        ("The Fifth Season", ("N. K. Jemisin",), 2015, ("Fantasy", "Dystopian"), "The Broken Earth", 1),
        ("Hyperion", ("Dan Simmons",), 1989, ("Space Opera", "Science Fiction"), "Hyperion Cantos", 1),
        ("Snow Crash", ("Neal Stephenson",), 1992, ("Cyberpunk", "Satire"), None, None),
        ("The Three-Body Problem", ("Liu Cixin",), 2008, ("Science Fiction", "First Contact"), "Remembrance of Earth's Past", 1),
    ],
    "design-craft": [
        ("The Design of Everyday Things", ("Don Norman",), 1988, ("Design", "Usability"), None, None),
        ("Thinking with Type", ("Ellen Lupton",), 2004, ("Typography", "Graphic Design"), None, None),
        ("The Elements of Typographic Style", ("Robert Bringhurst",), 1992, ("Typography", "Design"), None, None),
        ("A Pattern Language", ("Christopher Alexander",), 1977, ("Architecture", "Urban Design"), None, None),
        ("The Art of Looking", ("Lance Esplund",), 2018, ("Art", "Art Criticism"), None, None),
        ("Ways of Seeing", ("John Berger",), 1972, ("Art", "Visual Culture"), None, None),
        ("The Photographer's Eye", ("John Szarkowski",), 1966, ("Photography", "Composition"), None, None),
        ("The Craftsman", ("Richard Sennett",), 2008, ("Craft", "Work"), None, None),
        ("The Shape of Design", ("Frank Chimero",), 2012, ("Design", "Creativity"), None, None),
        ("Making Music", ("Dennis DeSantis",), 2014, ("Music", "Production"), None, None),
        ("The Visual Display of Quantitative Information", ("Edward R. Tufte",), 1983, ("Information Design", "Statistics"), None, None),
        ("Color: A Natural History of the Palette", ("Victoria Finlay",), 2002, ("Color", "Art History"), None, None),
        ("The Architecture of Happiness", ("Alain de Botton",), 2006, ("Architecture", "Aesthetics"), None, None),
    ],
    "travel-culture": [
        ("The Geography of Bliss", ("Eric Weiner",), 2008, ("Travel", "Happiness"), None, None),
        ("In Patagonia", ("Bruce Chatwin",), 1977, ("Travel", "Adventure"), None, None),
        ("The Great Railway Bazaar", ("Paul Theroux",), 1975, ("Travel", "Trains"), None, None),
        ("A Cook's Tour", ("Anthony Bourdain",), 2001, ("Food", "Travel"), None, None),
        ("Kitchen Confidential", ("Anthony Bourdain",), 2000, ("Food", "Memoir"), None, None),
        ("Salt: A World History", ("Mark Kurlansky",), 2002, ("Food", "History"), None, None),
        ("The Lost City of Z", ("David Grann",), 2009, ("Exploration", "Amazon"), None, None),
        ("Coming into the Country", ("John McPhee",), 1976, ("Alaska", "Outdoors"), None, None),
        ("The Japanese Mind", ("Roger J. Davies", "Osamu Ikeno"), 2002, ("Japan", "Culture"), None, None),
        ("Eat, Pray, Love", ("Elizabeth Gilbert",), 2006, ("Travel", "Self-Discovery"), None, None),
        ("The Old Ways", ("Robert Macfarlane",), 2012, ("Walking", "Landscape"), None, None),
        ("Anthropology: Why It Matters", ("Tim Ingold",), 2018, ("Anthropology", "Culture"), None, None),
    ],
    "self-mastery": [
        ("Atomic Habits", ("James Clear",), 2018, ("Habits", "Productivity"), None, None),
        ("Deep Work", ("Cal Newport",), 2016, ("Focus", "Productivity"), None, None),
        ("The 7 Habits of Highly Effective People", ("Stephen R. Covey",), 1989, ("Habits", "Self Improvement"), None, None),
        ("Getting Things Done", ("David Allen",), 2001, ("Productivity", "Time Management"), None, None),
        ("Mindset", ("Carol S. Dweck",), 2006, ("Mindset", "Learning"), None, None),
        ("The Power of Habit", ("Charles Duhigg",), 2012, ("Habits", "Behavior"), None, None),
        ("Essentialism", ("Greg McKeown",), 2014, ("Minimalism", "Focus"), None, None),
        ("The War of Art", ("Steven Pressfield",), 2002, ("Creativity", "Discipline"), None, None),
        ("Make Time", ("Jake Knapp", "John Zeratsky"), 2018, ("Time Management", "Focus"), None, None),
        ("The Miracle Morning", ("Hal Elrod",), 2012, ("Morning Routine", "Motivation"), None, None),
        ("How to Take Smart Notes", ("Sönke Ahrens",), 2017, ("Learning", "Note-Taking"), None, None),
        ("Four Thousand Weeks", ("Oliver Burkeman",), 2021, ("Time Management", "Philosophy"), None, None),
        ("The Now Habit", ("Neil Fiore",), 1989, ("Procrastination", "Productivity"), None, None),
    ],
    "general-collection": [
        ("The World Almanac and Book of Facts", ("World Almanac Editors",), 2024, ("Reference", "Almanac"), None, None),
        ("Guinness World Records 2025", ("Guinness World Records",), 2024, ("Records", "Trivia"), None, None),
        ("The Dictionary of Obscure Sorrows", ("John Koenig",), 2021, ("Words", "Neologisms"), None, None),
        ("Whitaker's Almanack", ("Whitaker's Editors",), 2023, ("Reference", "Almanac"), None, None),
        ("The New York Public Library Desk Reference", ("NYPL Editors",), 1993, ("Reference", "Handbook"), None, None),
        ("Schott's Original Miscellany", ("Ben Schott",), 2002, ("Miscellany", "Trivia"), None, None),
        ("The Book of General Ignorance", ("John Mitchinson", "John Lloyd"), 2006, ("Trivia", "Curiosities"), None, None),
        ("Uncle John's Bathroom Reader", ("Bathroom Readers' Institute",), 1988, ("Trivia", "Humor"), None, None),
        ("The Professor and the Madman", ("Simon Winchester",), 1998, ("Reference", "Lexicography"), None, None),
        ("Word by Word: The Secret Life of Dictionaries", ("Kory Stamper",), 2017, ("Dictionaries", "Lexicography"), None, None),
        ("Merriam-Webster's Collegiate Dictionary", ("Merriam-Webster",), 2003, ("Dictionary", "Reference"), None, None),
        ("The World Factbook", ("Central Intelligence Agency",), 2023, ("Reference", "Geography"), None, None),
    ],
}

_CANONICAL_TAG = {
    "software-engineering": "Software Engineering",
    "business-strategy": "Business",
    "finance-economics": "Finance",
    "history-geopolitics": "History",
    "philosophy-ideas": "Philosophy",
    "science-nature": "Science",
    "psychology-mind": "Psychology",
    "biography-memoir": "Biography",
    "fiction-literature": "Fiction",
    "scifi-fantasy": "Science Fiction",
    "design-craft": "Design",
    "travel-culture": "Travel",
    "self-mastery": "Productivity",
    "general-collection": None,
}

_DEMO_SHELVES = [
    (1, "Humble Bundle - O'Reilly Programming"),
    (2, "Staff Picks"),
    (3, "Book Club"),
    (4, "To Read"),
    (5, "Favorites"),
    (6, "Summer Reading"),
    (7, "Reference Desk"),
    (8, "Prize Winners"),
]

_BLURBS = {
    "software-engineering": "A hands-on guide that distills hard-won engineering practice into principles you can apply immediately. {author} works through real trade-offs in design, testing, and the human side of shipping software that lasts.",
    "business-strategy": "A clear-eyed look at how organizations actually win. {author} combines case studies and field research into a practical playbook for leaders, operators, and founders.",
    "finance-economics": "Money, markets, and the incentives that move them. {author} explains the forces behind prices, wealth, and risk with unusual clarity and a long historical view.",
    "history-geopolitics": "A sweeping narrative of power, conflict, and the choices that shaped the modern world. {author} draws on deep archival research to bring the past into sharp focus.",
    "philosophy-ideas": "An enduring invitation to think carefully about how to live. {author} examines reason, ethics, and meaning in prose that rewards slow reading and re-reading.",
    "science-nature": "A luminous tour of the natural world and the methods we use to understand it. {author} makes complex ideas feel inevitable, from first principles to open questions.",
    "psychology-mind": "What the mind does, why it does it, and how to work with it rather than against it. {author} blends research and clinical insight into a humane account of behavior.",
    "biography-memoir": "A life rendered in full: the ambition, the setbacks, and the private moments behind the public story. {author} writes with intimacy and unflinching honesty.",
    "fiction-literature": "A novel of voice, memory, and consequence. {author} builds a world that feels lived-in, where small decisions ripple outward into something unforgettable.",
    "scifi-fantasy": "An imagined world with its own physics, politics, and heart. {author} delivers wonder and ideas in equal measure, anchored by characters you will not forget.",
    "design-craft": "A celebration of making things well. {author} shows how form, material, and attention combine into work that feels effortless — and how to get there yourself.",
    "travel-culture": "A journey through places and the people who shape them. {author} observes food, language, and landscape with a curious, generous eye.",
    "self-mastery": "A practical system for doing the work that matters. {author} replaces hustle mythology with small, durable changes that compound over time.",
    "general-collection": "A dependable reference to keep within reach. Curious facts, careful definitions, and the odd delightful tangent for idle browsing and serious lookup alike.",
}

_PUBLISHERS = (
    "O'Reilly Media", "Penguin Books", "HarperCollins", "Farrar, Straus and Giroux",
    "Simon & Schuster", "Random House", "W. W. Norton", "Princeton University Press",
    "MIT Press", "Vintage", "Picador", "Riverhead Books", "Basic Books",
    "Houghton Mifflin Harcourt", "Tor Books", "Orbit", "Knopf", "Pantheon",
)

_FORMAT_POOL = ("EPUB", "PDF", "MOBI", "AZW3")
_LANGUAGE_POOL = (("eng",), ("eng",), ("eng",), ("eng", "fre"), ("deu",), ("spa",), ("jpn",), ("eng", "rus"))


def _canonical_tag(wing_id: str, extra_tags: tuple) -> str | None:
    if wing_id == "scifi-fantasy":
        fantasy_markers = {"Fantasy", "Epic Fantasy", "Magic"}
        return "Fantasy" if fantasy_markers.intersection(extra_tags) else "Science Fiction"
    if wing_id == "fiction-literature" and "Poetry" in extra_tags:
        return "Poetry"
    if wing_id == "travel-culture" and ({"Culture", "Anthropology"} & set(extra_tags)):
        return "Culture"
    return _CANONICAL_TAG[wing_id]


def _sort_title(title: str) -> str:
    for article in ("The ", "A ", "An "):
        if title.startswith(article):
            return f"{title[len(article):]}, {article.strip()}"
    return title


class DemoLibrary:
    """Deterministic 180-book demo catalog with the same interface as CalibreLibrary."""

    mode = "demo"

    def __init__(self, settings: Settings, cover_store: CoverStore):
        self.settings = settings
        self.cover_store = cover_store
        self.catalog = self._build_catalog()

    def reload_if_changed(self, force: bool = False) -> bool:
        return False  # demo data is static

    def _build_catalog(self) -> Catalog:
        books: list[Book] = []
        book_id = 0
        for wing_id, entries in _DEMO_DATA.items():
            wing = classifier.WING_BY_ID[wing_id]
            for title, authors, year, extra_tags, series, series_index in entries:
                book_id += 1
                rng = random.Random(1800 + book_id)
                canonical = _canonical_tag(wing_id, extra_tags)
                tags = ([canonical] if canonical else []) + list(extra_tags)
                if wing_id == "software-engineering" and book_id % 3 == 0:
                    tags.append("Source: Humble Bundle")
                elif year <= 1970 and book_id % 4 == 0:
                    tags.append("Source: Project Gutenberg")
                elif book_id % 17 == 0:
                    tags.append("Source: Standard Ebooks")

                shelves: list[str] = []
                if wing_id == "software-engineering" and rng.random() < 0.55:
                    shelves.append(_DEMO_SHELVES[0][1])
                if wing_id == "general-collection":
                    shelves.append(_DEMO_SHELVES[6][1])
                if rng.random() < 0.22:
                    shelves.append(_DEMO_SHELVES[1][1])
                if rng.random() < 0.18:
                    shelves.append(_DEMO_SHELVES[2][1])
                if rng.random() < 0.30:
                    shelves.append(_DEMO_SHELVES[3][1])
                if rng.random() < 0.15:
                    shelves.append(_DEMO_SHELVES[4][1])
                if wing_id in {"fiction-literature", "scifi-fantasy"} and rng.random() < 0.2:
                    shelves.append(_DEMO_SHELVES[7][1])
                if rng.random() < 0.12:
                    shelves.append(_DEMO_SHELVES[5][1])

                rating_roll = rng.random()
                rating = None if rating_roll < 0.15 else rng.choice((2, 3, 3, 4, 4, 4, 5, 5))
                pages = rng.randint(144, 620)
                if wing_id == "scifi-fantasy":
                    pages = rng.randint(280, 980)
                if wing_id == "general-collection":
                    pages = rng.randint(320, 1100)

                formats = []
                for fmt in rng.sample(_FORMAT_POOL, rng.choice((1, 1, 2, 2, 3))):
                    formats.append({"format": fmt, "sizeBytes": rng.randint(350_000, 24_000_000)})
                formats.sort(key=lambda f: f["format"])

                read_roll = rng.random()
                read_status = "unread" if read_roll < 0.60 else ("reading" if read_roll < 0.75 else "read")

                added = datetime(
                    rng.choice((2023, 2024, 2025, 2026)),
                    rng.randint(1, 12),
                    rng.randint(1, 28),
                    rng.randint(0, 23),
                    rng.randint(0, 59),
                    tzinfo=timezone.utc,
                )
                color = fallback_color(title, wing_id)
                isbn = "978" + "".join(str(rng.randint(0, 9)) for _ in range(10))
                languages = list(rng.choice(_LANGUAGE_POOL))
                description = _BLURBS[wing_id].format(author=authors[0])

                summary = {
                    "id": book_id,
                    "title": title,
                    "sortTitle": _sort_title(title),
                    "authors": list(authors),
                    "authorSort": ", ".join(reversed(authors[0].rsplit(" ", 1))) if " " in authors[0] else authors[0],
                    "wing": wing.name,
                    "wingId": wing.id,
                    "tags": tags,
                    "shelves": shelves,
                    "series": series,
                    "seriesIndex": series_index if series else None,
                    "publisher": rng.choice(_PUBLISHERS),
                    "pubYear": year,
                    "addedAt": added.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "rating": rating,
                    "pages": pages,
                    "formats": formats,
                    "hasCover": True,
                    "readStatus": read_status,
                    "color": color,
                    "atlasIndex": 0,
                    "atlasCol": 0,
                    "atlasRow": 0,
                    "coverUrl": f"/api/books/{book_id}/cover",
                    "thumbUrl": f"/api/books/{book_id}/cover?size=thumb",
                    "cwaUrl": (
                        f"{self.settings.cwa_public_url}/book/{book_id}"
                        if self.settings.cwa_public_url
                        else None
                    ),
                }
                books.append(
                    Book(
                        summary=summary,
                        description=description,
                        identifiers={"isbn": isbn},
                        languages=languages,
                        cover_path=None,
                        cover_mtime=0,
                        demo_cover=True,
                    )
                )

        books.sort(key=lambda b: (b.summary["sortTitle"].casefold(), b.id))
        for position, book in enumerate(books):
            slot = position % PER_ATLAS
            book.summary["atlasIndex"] = position // PER_ATLAS
            book.summary["atlasCol"] = slot % 16
            book.summary["atlasRow"] = slot // 16

        shelf_counter = {name: 0 for _sid, name in _DEMO_SHELVES}
        tag_counter: dict[str, int] = {}
        format_counter: dict[str, int] = {}
        for book in books:
            for shelf in book.summary["shelves"]:
                shelf_counter[shelf] = shelf_counter.get(shelf, 0) + 1
            for tag in book.summary["tags"]:
                if not classifier.is_noise_tag(tag):
                    tag_counter[tag] = tag_counter.get(tag, 0) + 1
            for fmt in book.summary["formats"]:
                format_counter[fmt["format"]] = format_counter.get(fmt["format"], 0) + 1

        meta = {
            "mode": self.mode,
            "bookCount": len(books),
            "cwaPublicUrl": self.settings.cwa_public_url or None,
            "wings": classifier.wing_counts([b.summary["wingId"] for b in books]),
            "shelves": [
                {"id": sid, "name": name, "count": shelf_counter.get(name, 0)}
                for sid, name in _DEMO_SHELVES
                if shelf_counter.get(name, 0) > 0
            ],
            "topTags": [
                {"name": name, "count": count}
                for name, count in sorted(tag_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:24]
            ],
            "formats": [fmt for fmt, _ in sorted(format_counter.items(), key=lambda kv: (-kv[1], kv[0]))],
        }
        parts = [self.mode, str(len(books))]
        parts.extend(f"{b.id}:{b.cover_mtime}" for b in books)
        version = hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:12]
        return Catalog(
            books=books,
            summaries=[b.summary for b in books],
            meta=meta,
            version=version,
            index=BookIndex(books),
            loaded_at=datetime.now(timezone.utc),
        )

    def detail(self, book_id: int) -> dict | None:
        book = self.catalog.index.by_id.get(book_id)
        if book is None:
            return None
        return {
            "id": book.id,
            "description": book.description,
            "identifiers": book.identifiers,
            "languages": book.languages,
            "similarIds": self.catalog.index.similar(book_id),
        }