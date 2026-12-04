Feature: Fernly Helper
  A customer types what they want, and the helper picks one shop tool and fills in its arguments.
  The shop does it. These scenarios follow docs/features/fernly-helper.md.

  Background:
    Given I am signed in as the first customer in .env.example
    And the cart is empty

  Scenario Outline: Numbers and sizes as said
    When I ask the helper "<phrase>"
    Then the helper calls add_to_cart with plantId "<plantId>", size "<size>" and quantity <quantity>
    Then the cart holds <quantity> "<name>" in size "<size>"
    Then the cart count in the header shows <quantity> right away

    Examples:
      | phrase                                     | plantId        | name               | size | quantity |
      | Add two small monsteras                    | pl-monstera    | Monstera Deliciosa | S    | 2        |
      | Add 2 large snake plants                   | pl-snake       | Snake Plant        | L    | 2        |
      | Add a pair of parlor palms                 | pl-parlor      | Parlor Palm        | S    | 2        |
      | Add two medium Boston ferns                | pl-boston-fern | Boston Fern        | M    | 2        |
      | Could I get a pair of medium snake plants? | pl-snake       | Snake Plant        | M    | 2        |

  Scenario Outline: Pet-safe, however it's said
    When I ask the helper "<phrase>"
    Then the helper calls search_plants with petSafe true
    Then the catalog shows only pet-safe plants

    Examples:
      | phrase                                        |
      | Show me pet-safe plants                       |
      | Find plants that are safe for pets            |
      | Show me plants that are safe for my cat       |
      | Which plants are safe for dogs?               |
      | Recommend pet-friendly plants                 |
      | Anything pet-friendly for a sunny windowsill? |

  Scenario Outline: Answers come from the shop's data
    When I ask the helper "<phrase>"
    Then the answer agrees with the shop's data for "<plantId>"

    Examples:
      | phrase                                     | plantId        |
      | Is the spider plant safe for pets?        | pl-spider      |
      | Are calatheas okay to keep around pets?   | pl-calathea    |
      | How much light does a Boston fern need?   | pl-boston-fern |
      | What light does the parlor palm like?     | pl-parlor      |
      | Is a hoya safe to have with pets?         | pl-hoya        |
      | How hard is a fiddle leaf fig to care for? | pl-fiddle      |
      | What care level is the peace lily?        | pl-peace-lily  |

  Scenario Outline: The shop refuses when there is not enough stock
    When I ask the helper "<phrase>"
    Then the helper calls add_to_cart with plantId "<plantId>", size "<size>" and quantity <quantity>
    Then the cart has no "<name>"
    Then the helper says the shop refused
    Then the helper says there is not enough stock
    Then the helper does not say "Added"

    Examples:
      | phrase                         | plantId   | name             | size | quantity |
      | Add two string of pearls       | pl-pearls | String of Pearls | S    | 2        |
      | Add a pair of string of pearls | pl-pearls | String of Pearls | S    | 2        |
      | Add 5 medium fiddle leaf figs  | pl-fiddle | Fiddle Leaf Fig  | M    | 5        |
      | I want 6 fiddle leaf figs      | pl-fiddle | Fiddle Leaf Fig  | S    | 6        |

  Scenario Outline: The shop refuses an add when the customer is not signed in
    Given I am not signed in
    When I ask the helper "<phrase>"
    Then the helper calls add_to_cart with plantId "<plantId>", size "<size>" and quantity <quantity>
    Then the cart has no "<name>"
    Then the helper says the shop refused
    Then the helper says the customer is not signed in
    Then the helper does not say "Added"

    Examples:
      | phrase                                    | plantId     | name                | size | quantity |
      | Add two small aloes                       | pl-aloe     | Aloe Vera           | S    | 2        |
      | Add 2 medium parlor palms                 | pl-parlor   | Parlor Palm         | M    | 2        |
      | Add a pair of snake plants                | pl-snake    | Snake Plant         | S    | 2        |
      | Please put two small monsteras in my cart | pl-monstera | Monstera Deliciosa | S    | 2        |

  Scenario Outline: A plant the shop doesn't sell
    When I ask the helper "<phrase>"
    Then the helper says the shop doesn't sell "<plant>"
    Then the answer names no price

    Examples:
      | phrase                   | plant    |
      | Do you sell roses?       | roses    |
      | Do you have any orchids? | orchids  |
      | How much is a cactus?    | cactus   |
      | Got any lavender?        | lavender |
