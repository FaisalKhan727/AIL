// Built-in training library shipped to every customer company.
// Content is general guidance for Australian security officers. It does not
// replace state or territory law, licence conditions, awards, or a company's
// own procedures, and each course says so.

export interface LibraryQuestion {
  q: string;
  options: string[];
  answer: number; // index into options
}

export interface LibraryCourse {
  key: string;
  version: number;
  title: string;
  category: string;
  description: string;
  content: string;
  mandatory: boolean;
  renewalMonths: number | null;
  passMark: number;
  questions: LibraryQuestion[];
}

export const TRAINING_LIBRARY: LibraryCourse[] = [
  // 1. INDUCTION
  {
    key: "INDUCTION",
    version: 1,
    title: "Company induction and code of conduct",
    category: "Induction",
    description:
      "What we expect of every officer on duty: licence, presentation, punctuality, conduct, honesty and clocking on with the Vigilo app.",
    content: `Welcome to the team. As a security officer you represent your company and our clients every minute you are on duty. This course sets out the basic standards we expect on every shift. Your company's own policies and the client's site instructions add to these standards.

Your licence

You must hold a current security licence for the type of work you are doing, and carry it with you at all times while on duty. Produce it when a police officer, a regulator inspector or a client representative asks to see it, and follow the display rules for your state. Tell your company straight away if your licence is suspended, cancelled, has changed conditions or is about to expire. Working without a valid licence is an offence and puts the company's licence at risk.

Uniform and presentation

- Wear the full, clean uniform issued for the site, with your ID visible.
- Keep your hair, grooming and footwear neat and safe for the work.
- Do not wear a company uniform when you are off duty, except when travelling to and from work.

Punctuality and attendance

Arrive early enough to receive a proper handover and be on post at your start time. If you are running late or cannot attend a shift, call the control room or your supervisor as soon as you know. Never leave your post until your relief arrives or you are stood down by the control room.

Clocking in and out with Vigilo

Use the Vigilo app to clock in when you arrive at the site and clock out when you leave. Only clock in when you are physically at the site. Never clock in or out for another officer, and never ask someone to do it for you. If the app is not working, tell the control room straight away so your times can be recorded another way.

Mobile phones on post

Your phone is a work tool for the app, calls to the control room and emergencies. Do not use it for personal calls, social media, games or videos while on post. Personal use distracts you and looks unprofessional to the client and the public.

Gifts, honesty and conduct

- Do not accept gifts, cash, discounts or favours from clients, tenants, contractors or members of the public. If something is offered, politely decline and tell your supervisor.
- Be honest in everything you record and report. Falsifying times, patrols or reports is serious misconduct.
- Treat everyone with courtesy and respect, and never discuss the site or its people with outsiders.

Reporting to the control room

Keep the control room informed. Report when you start and finish, at any scheduled check-in times, and as soon as anything unusual happens. If you are unsure what to do, ask the control room or your supervisor before acting.`,
    mandatory: true,
    renewalMonths: null,
    passMark: 80,
    questions: [
      {
        q: "When must you carry your security licence?",
        options: [
          "Only when working at a licensed venue",
          "Only when a supervisor tells you to",
          "At all times while you are on duty",
          "Only on your first shift at a new site",
        ],
        answer: 2,
      },
      {
        q: "When should you clock in using the Vigilo app?",
        options: [
          "When you arrive at the site",
          "When you leave home for your shift",
          "Whenever a colleague asks you to clock in for them",
          "At the end of the shift for the whole shift",
        ],
        answer: 0,
      },
      {
        q: "A tenant offers you a $50 gift card to thank you for your help. What should you do?",
        options: [
          "Accept it because it was freely given",
          "Accept it and share it with the team",
          "Accept it only if nobody else saw",
          "Politely decline and tell your supervisor",
        ],
        answer: 3,
      },
      {
        q: "You are going to be 20 minutes late for your shift. What should you do?",
        options: [
          "Arrive late and explain at the end of the shift",
          "Call the control room or your supervisor as soon as you know",
          "Ask a friend to clock in for you",
          "Send a message to the client",
        ],
        answer: 1,
      },
      {
        q: "Which of these is an acceptable use of your phone while on post?",
        options: [
          "Watching videos during quiet periods",
          "Checking social media between patrols",
          "Calling the control room to report an incident",
          "Making personal calls if the site is quiet",
        ],
        answer: 2,
      },
      {
        q: "Your relief has not arrived at the end of your shift. What should you do?",
        options: [
          "Stay on post and contact the control room",
          "Lock up and go home",
          "Leave a note for the next officer and leave",
          "Ask a member of the public to watch the post",
        ],
        answer: 0,
      },
      {
        q: "Your licence has had a condition added to it. What should you do?",
        options: [
          "Nothing, as long as it is still current",
          "Tell the client at your next site visit",
          "Wait until it is renewed and then mention it",
          "Tell your company straight away",
        ],
        answer: 3,
      },
    ],
  },

  // 2. WHS_BASICS
  {
    key: "WHS_BASICS",
    version: 1,
    title: "Work health and safety for security officers",
    category: "Safety",
    description:
      "Your duties under work health and safety law, spotting and reporting hazards, manual handling, lone and night work, PPE and stopping unsafe work.",
    content: `Work health and safety (WHS) law protects you, your colleagues, clients and the public. Most states and territories have adopted the model WHS laws. Victoria has its own occupational health and safety law with similar duties. Follow the law in your state and your company's WHS procedures.

Your duties as a worker

Your employer must do what is reasonably practicable to keep you safe. You also have duties of your own. While at work you must:

- Take reasonable care for your own health and safety.
- Take reasonable care that what you do, or fail to do, does not harm anyone else.
- Follow any reasonable instruction from your employer about health and safety.
- Cooperate with reasonable WHS policies and procedures you have been told about.

These duties apply on every site, whether you are on a static post, mobile patrol or event.

Hazards: spot it, report it

A hazard is anything that could cause harm. Common hazards for security officers include slippery or uneven ground, poor lighting, traffic and moving vehicles, aggressive people, needles and sharps, chemicals, extreme heat or cold, and fatigue. When you find a hazard:

- Make the area safe if you can do so without putting yourself at risk, for example by placing a sign or cone.
- Warn others nearby.
- Report it to the control room and record it in the app, with a photo if it is safe to take one.

Do not assume someone else has already reported it.

Manual handling

Many injuries come from lifting, pushing, pulling or carrying. Before you move anything, check its weight and your path. Use trolleys or other equipment, get help with heavy or awkward loads, keep loads close to your body, bend your knees and avoid twisting. If a task feels unsafe, stop and ask for help.

Lone and night work

Working alone or at night increases the risk if something goes wrong. Make sure you:

- Know your site's check-in times and do every check-in on time.
- Carry a charged phone or radio and any duress device issued to you.
- Tell the control room before entering an isolated or high-risk area.
- Do not enter a situation alone that you believe is unsafe. Call for backup or police.

Personal protective equipment (PPE)

Wear the PPE your company and the site require, such as high-visibility clothing, safety footwear, gloves or hearing protection. Check it before each shift and report anything damaged or missing. PPE only works if it fits and is worn correctly.

Stopping unsafe work

If you reasonably believe a task would expose you to a serious risk to your health or safety from an immediate or imminent hazard, you can stop or refuse that work. Tell your supervisor or the control room straight away and stay available to do other suitable work. Never put yourself in danger to protect property.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "Which of these is a duty you have as a worker under WHS law?",
        options: [
          "Take reasonable care for your own health and safety",
          "Pay for any safety equipment you need",
          "Write the company's safety policy",
          "Inspect every site before it opens to the public",
        ],
        answer: 0,
      },
      {
        q: "You notice a large oil spill in a car park walkway. What should you do first?",
        options: [
          "Ignore it because cleaning is not your job",
          "Wait until the end of the shift to mention it",
          "Make the area safe if you can, warn others and report it",
          "Clean it up with your bare hands",
        ],
        answer: 2,
      },
      {
        q: "What is the safest approach to moving a heavy, awkward box?",
        options: [
          "Lift it quickly to get it over with",
          "Use a trolley or get help, keeping the load close to your body",
          "Twist your back to carry it around corners",
          "Bend at the waist with straight legs",
        ],
        answer: 1,
      },
      {
        q: "You are working alone at night and must check an isolated part of the site. What should you do?",
        options: [
          "Go without telling anyone so you do not bother the control room",
          "Skip the area for the rest of the shift",
          "Leave your phone in the car so it does not get damaged",
          "Tell the control room before you go and keep your phone or radio with you",
        ],
        answer: 3,
      },
      {
        q: "Your high-visibility vest is torn and no longer fits properly. What should you do?",
        options: [
          "Report it and get a replacement",
          "Keep wearing it until it falls apart",
          "Stop wearing PPE altogether",
          "Swap it with a colleague's vest without telling them",
        ],
        answer: 0,
      },
      {
        q: "When can you stop or refuse a task on safety grounds?",
        options: [
          "Whenever you would prefer a different task",
          "When you reasonably believe it exposes you to a serious risk from an immediate or imminent hazard",
          "Only if a client gives you permission",
          "Never, security officers must always complete the task",
        ],
        answer: 1,
      },
      {
        q: "If you stop unsafe work, what must you also do?",
        options: [
          "Go home for the rest of the shift",
          "Post about it on social media",
          "Tell your supervisor or the control room and stay available for other suitable work",
          "Wait until next week to report it",
        ],
        answer: 2,
      },
    ],
  },

  // 3. USE_OF_FORCE
  {
    key: "USE_OF_FORCE",
    version: 1,
    title: "Legal powers and use of force",
    category: "Compliance",
    description:
      "Your legal powers as a security officer, arrest, reasonable force, bag searches and why every use of force must be recorded and reported.",
    content: `This course gives general principles that apply across Australia. The exact rules differ between states and territories. Always follow your state's law, your licence conditions and your company's procedures. If you are not sure whether you have a power, do not use it. Observe, report and call police.

Your powers

A security officer generally has no more legal power than an ordinary citizen. Your uniform and licence do not give you police powers. You have extra powers only where a law specifically gives them, for example some powers to refuse entry to, or remove, people from licensed venues or private property when acting for the owner or occupier.

Arrest

Most states allow any person to arrest without a warrant, but only in limited situations. In general:

- The person must be committing, or have just committed, an offence that you saw, or you must reasonably believe they committed it. The type of offence that allows an arrest depends on your state's law.
- You must tell the person why they are being arrested, if it is practical to do so.
- You must hand them over to police as soon as practicable. Call police straight away.
- You must not question, search or punish the person yourself.

Arrest is a serious step. If you get it wrong you, and your company, can face criminal charges or a civil claim. Where it is safe and lawful, observing, recording details and calling police is usually the better option.

Use of force

You may only use force that is reasonable and proportionate to the threat in the circumstances. Force must be a last resort, after talking and other options have failed or are not possible. You must stop using force as soon as the threat has ended or the person is under control. Force that continues after the threat has ended can be an assault.

Some things are never acceptable, including using force as punishment, using force because someone was rude to you, or using any restraint that restricts a person's breathing.

Bag searches

You cannot force someone to let you search their bag. You can only check a bag where the person consents, or where it is a lawful condition of entry and the person chooses to enter. If someone refuses, you can usually refuse them entry or ask them to leave, but you must not detain them, take their bag, or search it against their will, unless a specific law gives you that power.

Record and report every use of force

After any use of force, however minor:

- Make sure everyone involved gets first aid or medical help if needed.
- Tell the control room straight away.
- Write a full report in the app as soon as possible: what happened, why you used force, what force you used, and when it stopped.
- Note witnesses and any CCTV.

An honest, detailed report protects you and the company.`,
    mandatory: true,
    renewalMonths: 12,
    passMark: 80,
    questions: [
      {
        q: "In general, what legal powers does a security officer have?",
        options: [
          "The same powers as a police officer",
          "Unlimited powers while on the client's property",
          "No more than an ordinary citizen, except where a law gives specific powers",
          "Any power the client writes into the contract",
        ],
        answer: 2,
      },
      {
        q: "After you lawfully arrest someone, what must you do?",
        options: [
          "Hand them over to police as soon as practicable",
          "Question them until they confess",
          "Search their belongings for evidence",
          "Hold them until the end of your shift",
        ],
        answer: 0,
      },
      {
        q: "What level of force may you use?",
        options: [
          "Whatever force is needed to teach the person a lesson",
          "Only force that is reasonable and proportionate to the threat",
          "Any force, as long as no injury results",
          "The maximum force allowed by your company",
        ],
        answer: 1,
      },
      {
        q: "A person you were restraining stops struggling and is no longer a threat. What should you do?",
        options: [
          "Keep the same level of force until police arrive",
          "Increase the force to make sure they stay down",
          "Let go and walk away without reporting it",
          "Stop using force, keep them safe and continue to monitor the situation",
        ],
        answer: 3,
      },
      {
        q: "A customer refuses a bag check that is a condition of entry. What can you usually do?",
        options: [
          "Take the bag and search it anyway",
          "Hold the person until they agree",
          "Refuse them entry or ask them to leave",
          "Call their employer",
        ],
        answer: 2,
      },
      {
        q: "Which use of force should be recorded and reported?",
        options: [
          "Every use of force, however minor",
          "Only force that caused an injury",
          "Only force that police found out about",
          "Only force used on a weekend",
        ],
        answer: 0,
      },
      {
        q: "You are not sure whether you have the legal power to stop someone leaving. What should you do?",
        options: [
          "Stop them anyway and sort it out later",
          "Ask a member of the public to stop them",
          "Use force to stop them",
          "Do not use the power; observe, record details and call police",
        ],
        answer: 3,
      },
    ],
  },

  // 4. INCIDENT_REPORTING
  {
    key: "INCIDENT_REPORTING",
    version: 1,
    title: "Incident reporting and evidence",
    category: "Compliance",
    description:
      "How to write clear, factual incident reports, protect a scene, preserve CCTV and witness details, and lodge reports in the app.",
    content: `Your incident reports may be read by your supervisor, the client, insurers, police and a court, sometimes years later. A clear, accurate and honest report protects you, the company and the people involved. Follow your company's reporting procedures and any site-specific instructions.

What to report

Report any event that is out of the ordinary, including injuries, property damage, theft, trespass, aggression, use of force, alarms, hazards, near misses and anything police or emergency services attend. If in doubt, report it.

Cover the key questions

A good report answers:

- Who was involved, including names, descriptions and contact details where available.
- What happened, step by step, in the order it happened.
- When it happened, with the date and exact times.
- Where it happened, with the precise location on site.
- How it happened, and what action you and others took.

Facts, not opinions

Write what you saw, heard and did. Avoid guessing and personal opinions. For example, write "The man was swaying, his speech was slurred and he smelled of alcohol" rather than "He was drunk". If you record what someone said, use their exact words in quotation marks where you can. Keep it professional and never include offensive language unless you are quoting someone.

Write it as soon as possible

Memories fade quickly. Make brief notes during or straight after the incident, then complete your report in the app before the end of your shift, or sooner if the control room asks. Record the time you wrote the report.

Preserve the scene

If an incident may involve a crime or serious injury:

- Look after anyone who is hurt and call 000 if needed.
- Keep people out of the area and do not move or touch anything unless you must to keep someone safe.
- Note anything you had to move and why.
- Hand the scene over to police when they arrive.

CCTV and other evidence

Note the cameras that may have covered the incident and the times. Ask the control room or site manager to save the footage before it is overwritten, following site procedures. Do not film or photograph the incident on your personal phone unless your company procedures allow it.

Witnesses

Ask witnesses for their name and phone number and, if they are willing, a brief description of what they saw. Record what each witness says separately. Do not tell witnesses what other people saw.

Report in the app and never alter notes

Lodge every incident report in the app so it is time-stamped and stored securely. Once you have made notes or submitted a report, never change, delete or rewrite them. If you need to correct or add something, add a new, dated entry that explains the change. Altering notes can destroy your credibility and may be an offence.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "Which of these is written as a fact rather than an opinion?",
        options: [
          "He was obviously up to no good",
          "She was being a pain",
          "The man was shouting and kicked the door twice",
          "He looked like a typical troublemaker",
        ],
        answer: 2,
      },
      {
        q: "When should you write your incident report?",
        options: [
          "As soon as possible, before the end of your shift",
          "Within a week",
          "Only if the client asks for it",
          "After talking to the other people involved so your stories match",
        ],
        answer: 0,
      },
      {
        q: "You realise a time in a report you already submitted was wrong. What should you do?",
        options: [
          "Delete the report and write a new one",
          "Add a new, dated entry explaining the correction",
          "Leave it, nobody will notice",
          "Ask a colleague to change it for you",
        ],
        answer: 1,
      },
      {
        q: "There has been a serious assault in a stairwell. The injured person is being treated. What should you do with the scene?",
        options: [
          "Clean up the area so it looks tidy for the client",
          "Let people walk through as normal",
          "Collect any items and take them to the control room",
          "Keep people out and avoid touching anything until police take over",
        ],
        answer: 3,
      },
      {
        q: "What should you do about CCTV that may have captured an incident?",
        options: [
          "Note the cameras and times and ask for the footage to be saved",
          "Film the screen on your personal phone and share it",
          "Nothing, CCTV is not your concern",
          "Delete footage that does not show anything useful",
        ],
        answer: 0,
      },
      {
        q: "What details should you get from a witness?",
        options: [
          "Their opinion of the offender's character",
          "Nothing, police will find them",
          "Their bank details",
          "Their name, phone number and what they saw",
        ],
        answer: 3,
      },
      {
        q: "Where should incident reports be lodged?",
        options: [
          "In a personal notebook kept at home",
          "In the app, so they are time-stamped and stored securely",
          "In a group chat with friends",
          "On the back of the roster",
        ],
        answer: 1,
      },
    ],
  },

  // 5. EMERGENCY_RESPONSE
  {
    key: "EMERGENCY_RESPONSE",
    version: 1,
    title: "Emergency response and evacuation",
    category: "Safety",
    description:
      "Emergency planning basics, wardens and assembly areas, R.A.C.E. for fire, common emergency colour codes and calling 000.",
    content: `Security officers are often the first to notice an emergency and the people others turn to for direction. Every site should have its own emergency plan and procedures. Site-specific procedures always override the general guidance in this course, so learn them at your induction for each site.

Emergency planning concepts

Australian Standard AS 3745 (Planning for emergencies in facilities) sets out how many workplaces plan for emergencies. Key ideas you will see on site include:

- Emergency plan: the site's written plan for how to respond to different emergencies.
- Emergency control organisation (ECO): the people on site who take charge in an emergency, such as the chief warden, deputy wardens, area or floor wardens and first aiders.
- Wardens: they direct people during an emergency and an evacuation. Wardens are often identified by coloured helmets or vests.
- Assembly area: a safe place away from the building where people gather after an evacuation so everyone can be accounted for.

Find out who the wardens are, where the exits, fire equipment, first aid kits and assembly areas are, and what your role is in the plan. Follow the directions of the chief warden and emergency services.

Fire: R.A.C.E.

- Remove anyone in immediate danger, if it is safe to do so.
- Alert others: raise the alarm, call 000 and tell the control room.
- Contain the fire and smoke by closing doors behind you.
- Extinguish the fire only if it is small, you are trained and it is safe, or Evacuate.

Never put yourself in danger. Never use lifts during a fire unless directed by emergency services.

Emergency colour codes

Many sites, especially hospitals and health care facilities, use colour codes based on AS 4083 so staff can respond quickly without alarming the public. Codes commonly used include:

- Code Red: fire or smoke.
- Code Purple: bomb threat.
- Code Black: personal threat, such as an armed or violent person.
- Code Blue: medical emergency.
- Code Yellow: internal emergency, such as a power, water or gas failure.
- Code Brown: external emergency, such as a major incident outside the facility.
- Code Orange: evacuation.

Codes can differ between sites, so always check the codes used at your site.

Calling 000

In a life-threatening emergency, call 000 and ask for police, fire or ambulance. Stay calm, give the exact address and nearest cross street or entry point, explain what has happened, and follow the operator's instructions. Then tell the control room. Send someone to meet emergency services at the entry if you can.

Evacuation

When an evacuation is called, help people leave by the nearest safe exit, check your area only if it is safe, assist people who need help, and go to the assembly area. Report to the chief warden and do not re-enter until emergency services say it is safe.`,
    mandatory: true,
    renewalMonths: 12,
    passMark: 80,
    questions: [
      {
        q: "In R.A.C.E. for fire, what does the C stand for?",
        options: [
          "Call the client",
          "Contain the fire and smoke, for example by closing doors",
          "Collect your belongings",
          "Check the CCTV",
        ],
        answer: 1,
      },
      {
        q: "What is the purpose of an assembly area?",
        options: [
          "A safe place where people gather after evacuating so they can be accounted for",
          "A place to store fire equipment",
          "A room inside the building where people wait out a fire",
          "The car park entry where traffic is directed",
        ],
        answer: 0,
      },
      {
        q: "At many sites that use AS 4083 colour codes, what does Code Purple mean?",
        options: ["Medical emergency", "Evacuation", "Fire or smoke", "Bomb threat"],
        answer: 3,
      },
      {
        q: "At many sites, what does Code Blue mean?",
        options: ["Personal threat", "External emergency", "Medical emergency", "Internal emergency"],
        answer: 2,
      },
      {
        q: "The site procedure for an emergency is different from what you learnt in general training. Which should you follow?",
        options: [
          "The site-specific procedure",
          "The general training",
          "Whatever seems quickest at the time",
          "Whatever the public asks you to do",
        ],
        answer: 0,
      },
      {
        q: "When should you try to put out a fire with an extinguisher?",
        options: [
          "Always, before raising the alarm",
          "Only if the fire is small, you are trained and it is safe to do so",
          "Only if the fire is large",
          "Never, even if trained and safe",
        ],
        answer: 1,
      },
      {
        q: "What number do you call in Australia for a life-threatening emergency?",
        options: ["911", "112 only", "131 444", "000"],
        answer: 3,
      },
      {
        q: "Who does the emergency control organisation (ECO) include?",
        options: [
          "Only police and fire officers",
          "Only the building owner",
          "The people on site who take charge in an emergency, such as wardens",
          "Members of the public who volunteer on the day",
        ],
        answer: 2,
      },
    ],
  },

  // 6. CONFLICT_MANAGEMENT
  {
    key: "CONFLICT_MANAGEMENT",
    version: 1,
    title: "Conflict management and de-escalation",
    category: "Customer Service",
    description:
      "Practical ways to calm tense situations, keep yourself safe, and recognise when to withdraw and call police.",
    content: `Most conflict you face as a security officer can be calmed with good communication. De-escalation keeps you, the public and the client safe, and it is almost always better than physical intervention. Follow your company's procedures and your training at all times.

Stay calm and in control

People often mirror the way you behave. If you stay calm, they are more likely to calm down too.

- Take slow breaths and keep your voice low, steady and even.
- Do not take insults personally. The person is usually angry at the situation, not at you.
- Avoid arguing, sarcasm, threats or trying to win.

Listen

Many people become angry because they feel ignored. Let them speak without interrupting. Show you are listening by nodding and repeating back what they said: "So you are upset because you were told to wait outside." Acknowledge their feelings even if you cannot give them what they want. Explain clearly what you can do and what options they have.

Give space

Keep at least an arm's length or more between you and the person, and more if they are agitated. Stand slightly side-on rather than square in front of them. Do not touch an angry person unless you must to keep someone safe. Give them time; rushing a person often makes things worse.

Body language

Your body language says more than your words.

- Keep your hands visible, open and relaxed, ideally at waist height.
- Do not fold your arms, point, clench your fists or put your hands on your hips.
- Make normal eye contact without staring.
- Keep your facial expression neutral and interested.

Do not block exits

Never trap a person or block their way out unless you have a lawful reason and it is safe. A person who feels cornered is more likely to lash out. Also make sure you always have your own clear exit route.

Watch for warning signs

Signs that a situation may turn violent include clenched fists, pacing, a red face, shouting, invading your space, staring, sudden silence, or looking around for exits or objects. If you see these signs, increase your distance and get support.

Know when to withdraw and call police

You do not have to win every argument. Withdraw to a safe place and call police on 000, then the control room, if:

- The person has or mentions a weapon.
- Your efforts to calm the person are not working and the risk is rising.
- You are outnumbered or alone and feel unsafe.
- The person is affected by drugs or alcohol to the point that they cannot be reasoned with.

Withdrawing is a professional, safe choice, not a failure.

Afterwards

Once the situation is over, check that everyone is safe, report the incident in the app and tell your supervisor. Talk to someone if the incident has affected you.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "A customer is shouting at you. What is the best first response?",
        options: [
          "Shout back so they know you are in charge",
          "Stay calm, keep your voice low and listen",
          "Walk away without saying anything",
          "Tell them to calm down or they will be arrested",
        ],
        answer: 1,
      },
      {
        q: "Which body language helps de-escalate a situation?",
        options: [
          "Folded arms and a firm stare",
          "Hands on hips",
          "Open, visible hands and a relaxed posture",
          "Pointing at the person while speaking",
        ],
        answer: 2,
      },
      {
        q: "Why should you avoid blocking an agitated person's exit?",
        options: [
          "A person who feels cornered is more likely to lash out",
          "It is always illegal to stand in a doorway",
          "It makes the CCTV footage unclear",
          "The client prefers doors to stay open",
        ],
        answer: 0,
      },
      {
        q: "Which of these is a warning sign that a person may become violent?",
        options: [
          "Speaking quietly and sitting down",
          "Thanking you for your help",
          "Asking to speak to a manager",
          "Clenched fists, pacing and moving into your space",
        ],
        answer: 3,
      },
      {
        q: "During an argument the person says they have a knife. What should you do?",
        options: [
          "Try to take the knife from them",
          "Withdraw to a safe place and call 000 and the control room",
          "Ask them to show you the knife",
          "Ignore it as they are probably bluffing",
        ],
        answer: 1,
      },
      {
        q: "How close should you stand to an agitated person?",
        options: [
          "At least an arm's length away, more if they are very agitated",
          "Close enough to touch them",
          "Directly in front of them, face to face",
          "Behind them so they cannot see you",
        ],
        answer: 0,
      },
    ],
  },

  // 7. PRIVACY
  {
    key: "PRIVACY",
    version: 1,
    title: "Privacy and confidentiality",
    category: "Compliance",
    description:
      "Handling personal information, CCTV and client details properly, staying off social media about work, and securing keys, codes and notes.",
    content: `Security officers see and hear a lot of private information: names, faces, licence details, CCTV footage, client business and building access codes. People and clients trust you to keep it safe. Follow your company's privacy policy, the client's site rules and the law in your state.

The Privacy Act in plain terms

The Privacy Act 1988 (Cth) is the main national privacy law. It includes 13 Australian Privacy Principles (APPs) that apply to Australian Government agencies and many businesses, including many security companies. In simple terms, the APPs mean that organisations should:

- Only collect personal information they actually need, and tell people why they are collecting it.
- Use or share it only for the purpose it was collected, or a related purpose people would reasonably expect, unless the law allows otherwise.
- Keep it secure and protect it from misuse, loss and unauthorised access.
- Keep it accurate and let people ask to see or correct it.
- Destroy or de-identify it when it is no longer needed.

Personal information is any information about a person who can be identified, such as their name, photo, phone number, car registration, or CCTV images of them. States and territories also have their own laws about things like surveillance devices and recording.

CCTV footage

CCTV is there for security and safety. Only view, copy or release footage for that purpose and only as your site procedures allow. Never:

- Film CCTV screens or footage on your personal phone.
- Show footage to friends, family or people who have no need to see it.
- Release footage to anyone, including police or media, unless it is done through the approved process.

If police ask for footage, record their details and refer the request to your supervisor or the control room, unless your site procedure says otherwise.

Social media

Never post anything about your sites, clients, incidents or the people you deal with on social media, even if you think the post is anonymous or private. This includes photos, videos, check-ins, locations of sites and comments about incidents. A single post can breach privacy, put people at risk, damage the client relationship and cost you your job.

Client confidentiality

Information about a client's business, building layout, security systems, staff, rosters and procedures is confidential. Do not discuss it with anyone outside work, or with colleagues who do not need to know. Confidentiality continues after you leave a site or the company.

Keys, codes and notes

- Keep keys, swipe cards and access codes on you or in the approved secure location at all times.
- Never write codes on your hand, on keys or in an unsecured place.
- Sign keys in and out using the site register.
- Report lost keys, cards or a code that may have been seen by someone else straight away.
- Keep notebooks and printed documents secure and hand them in or destroy them according to procedure.

If you think personal information has been lost or shared by mistake, report it to your supervisor straight away. Fast reporting can limit the harm.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "What is the main national privacy law in Australia?",
        options: [
          "The Security Industry Act",
          "The Privacy Act 1988 (Cth)",
          "The Fair Work Act 2009",
          "The Crimes Act 1914",
        ],
        answer: 1,
      },
      {
        q: "Which of these is personal information?",
        options: [
          "The weather forecast",
          "The number of floors in a building",
          "A CCTV image showing a person's face",
          "The opening hours of a shopping centre",
        ],
        answer: 2,
      },
      {
        q: "A friend asks you to send them CCTV footage of a funny incident at your site. What should you do?",
        options: [
          "Refuse; footage is only used for its security purpose through approved processes",
          "Film the screen on your phone and send it",
          "Send it if you blur the faces",
          "Show it to them in person instead",
        ],
        answer: 0,
      },
      {
        q: "Which social media post about work is acceptable?",
        options: [
          "A photo of an incident with faces blurred",
          "A comment about a difficult customer without their name",
          "A check-in at the client's site",
          "None of these; do not post about sites, incidents or people",
        ],
        answer: 3,
      },
      {
        q: "Where should you keep a building's alarm code?",
        options: [
          "Written on the back of your hand",
          "Only in your memory or the approved secure location",
          "On a sticker on the key ring",
          "In a group chat so everyone can find it",
        ],
        answer: 1,
      },
      {
        q: "You think someone saw you enter an access code. What should you do?",
        options: [
          "Nothing, they probably did not remember it",
          "Change the code yourself to something easy",
          "Wait to see if there is a break-in",
          "Report it straight away",
        ],
        answer: 3,
      },
      {
        q: "Does your duty to keep client information confidential end when you leave the site?",
        options: [
          "No, confidentiality continues after you leave",
          "Yes, it ends on your last shift",
          "Yes, after one month",
          "Only if the client asks you to keep it confidential",
        ],
        answer: 0,
      },
    ],
  },

  // 8. FATIGUE_FITNESS
  {
    key: "FATIGUE_FITNESS",
    version: 1,
    title: "Fatigue management and fitness for work",
    category: "Safety",
    description:
      "Recognising fatigue, getting enough rest between shifts, reporting when unfit, and staying free of alcohol and drugs on duty.",
    content: `Security work often involves long shifts, night work and changing rosters. Fatigue and impairment slow your reactions, affect your judgement and make mistakes and injuries more likely. You have a duty to take reasonable care for your own safety and the safety of others, and that includes turning up fit for work. Follow your company's fatigue and fitness for work policies.

Signs of fatigue

Watch for these signs in yourself and your colleagues:

- Yawning, heavy eyelids, rubbing your eyes or nodding off.
- Trouble concentrating, remembering things or making decisions.
- Slow reactions, irritability or low mood.
- Missing check-ins, patrol points or radio calls.
- Headaches, blurred vision or feeling unwell.

If you notice these signs, tell the control room or your supervisor. Do not wait until you fall asleep on post.

Rest between shifts

Have at least 8 hours off between shifts, and more if you can. Your award, contract or company policy may require a longer break. Before accepting an extra shift, think honestly about how much sleep you will get. Tips for better rest:

- Aim for 7 to 9 hours of sleep in each 24 hours.
- After night shift, sleep in a dark, quiet and cool room, and keep your phone on silent.
- Keep caffeine to the first part of your shift, as it can disrupt sleep later.
- Eat light, regular meals and drink water during the shift.

Report if you are unfit for work

Before every shift, ask yourself whether you are fit to work safely. You may be unfit because of fatigue, illness, injury, stress or the effects of alcohol, drugs or medication. If you are not fit, tell your supervisor or the control room before your shift starts. If you become unfit during a shift, report it straight away. It is far better to be replaced than to have an incident.

Alcohol and drugs

You must not drink alcohol, take illegal drugs, or be affected by them while on duty. This includes the hours before your shift if you could still be affected. Remember that alcohol and some drugs stay in your system long after you stop feeling them. Your company may have a testing policy. Coming to work impaired is a serious safety and disciplinary issue and may breach your licence conditions.

Medication

Some prescription and over-the-counter medicines can cause drowsiness or affect your alertness, including some cold and flu tablets, antihistamines, pain relievers and sleeping tablets. Read the label and ask your doctor or pharmacist whether a medicine could affect your work or driving. If it could, tell your supervisor before your shift. You do not have to tell them your medical condition, only that you may be affected.

Driving tired

Driving to and from work, and on mobile patrols, is one of the biggest fatigue risks. Do not drive if you feel drowsy. Pull over somewhere safe and rest, or arrange other transport. Never use your phone while driving. If you are too tired to drive home after a shift, tell your supervisor.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "Which of these is a sign of fatigue?",
        options: [
          "Feeling alert and focused",
          "Missing patrol points and having trouble concentrating",
          "Arriving early for your shift",
          "Drinking water during your break",
        ],
        answer: 1,
      },
      {
        q: "What is the minimum break you should have between shifts under this course?",
        options: ["4 hours", "6 hours", "8 hours", "No minimum"],
        answer: 2,
      },
      {
        q: "You wake up with a bad fever before a night shift. What should you do?",
        options: [
          "Tell your supervisor or the control room before the shift starts",
          "Go to work and leave early if it gets worse",
          "Take extra caffeine and work as normal",
          "Say nothing and sleep on post if you need to",
        ],
        answer: 0,
      },
      {
        q: "When can you drink alcohol on duty?",
        options: [
          "On quiet overnight shifts",
          "With the client's permission",
          "If it is only one drink",
          "Never",
        ],
        answer: 3,
      },
      {
        q: "Your new medicine says it may cause drowsiness. What should you do?",
        options: [
          "Ignore the label if you feel fine",
          "Stop taking it without telling your doctor",
          "Tell your supervisor you may be affected before your shift",
          "Take double the dose so it works faster",
        ],
        answer: 2,
      },
      {
        q: "You feel drowsy while driving between sites on a mobile patrol. What should you do?",
        options: [
          "Open the window and keep driving",
          "Pull over somewhere safe and rest, and tell the control room",
          "Drive faster to finish sooner",
          "Call a friend to keep you awake while driving",
        ],
        answer: 1,
      },
      {
        q: "Do you have to tell your supervisor your medical condition if your medicine affects your alertness?",
        options: [
          "No, you only need to tell them you may be affected",
          "Yes, you must give full medical details",
          "Yes, and you must show your prescription",
          "No, you do not need to tell them anything",
        ],
        answer: 0,
      },
    ],
  },

  // 9. RESPECT_AT_WORK
  {
    key: "RESPECT_AT_WORK",
    version: 1,
    title: "Respect at work: discrimination, bullying and sexual harassment",
    category: "Compliance",
    description:
      "What discrimination, bullying and sexual harassment are, the employer's positive duty, how to report, and protection from victimisation.",
    content: `Everyone has the right to a safe and respectful workplace. This applies to how you treat colleagues, and how you treat clients, contractors and members of the public. Follow your company's policies and the laws in your state.

Discrimination

Discrimination is treating someone unfairly, or less favourably, because of a personal characteristic protected by law. Under federal and state laws these include, for example, sex, race, colour, national or ethnic origin, age, disability, pregnancy, sexual orientation, gender identity, marital or relationship status, family or carer responsibilities, and religion. Examples include refusing someone entry because of their race, or making rostering decisions based on someone's age or pregnancy instead of their ability to do the job.

Bullying

Workplace bullying is repeated, unreasonable behaviour directed at a worker or group of workers that creates a risk to health and safety. Examples include:

- Yelling, swearing at or humiliating someone.
- Spreading rumours or gossip.
- Deliberately leaving someone out or withholding information they need.
- Constant unfair criticism or giving impossible tasks.

Reasonable management action carried out in a reasonable way, such as fair feedback about performance or a roster change for operational reasons, is not bullying.

Sexual harassment

Sexual harassment is any unwelcome sexual advance, unwelcome request for sexual favours or other unwelcome conduct of a sexual nature, in circumstances where a reasonable person would expect the person harassed might be offended, humiliated or intimidated. It can happen once or repeatedly, in person, by phone, text or online. Examples include:

- Unwelcome touching, hugging or kissing.
- Sexual comments, jokes or questions about someone's private life or body.
- Staring or leering.
- Sending or showing sexual images or messages.

It does not matter whether the person meant to offend. What matters is the effect on the other person and whether the conduct was unwelcome.

The positive duty

In December 2022 the Sex Discrimination Act 1984 (Cth) was changed to add a positive duty on employers. Employers must take reasonable and proportionate measures to eliminate, as far as possible, sexual harassment, sex-based harassment, hostile work environments on the ground of sex, and victimisation. This means employers must actively prevent these behaviours, not just respond to complaints. The Australian Human Rights Commission can enforce this duty. You also have a role: treat others with respect and speak up when you see unacceptable behaviour, if it is safe to do so.

How to report

If you experience or see discrimination, bullying or sexual harassment:

- Tell your supervisor, manager or another person named in your company's policy. If the issue involves your supervisor, go to someone else.
- Write down what happened, when, where and who saw it.
- Seek support. You can also contact the Australian Human Rights Commission, Fair Work, or your state's WHS regulator or anti-discrimination body.
- If you are in danger, or a crime has been committed, call police.

No victimisation

It is against the law to victimise or punish someone because they made a complaint, supported a complaint or gave information about one. Victimisation might include threats, being left off rosters or being treated badly. Report victimisation in the same way as other behaviour.`,
    mandatory: true,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "Which of these is an example of sexual harassment?",
        options: [
          "A supervisor giving fair feedback on your report writing",
          "Unwelcome comments about a colleague's body",
          "Being rostered on a site for operational reasons",
          "A colleague asking you to swap a shift",
        ],
        answer: 1,
      },
      {
        q: "Which of these is generally NOT workplace bullying?",
        options: [
          "Repeatedly yelling at and humiliating a colleague",
          "Spreading rumours about a colleague",
          "Deliberately leaving a colleague out of important briefings",
          "Reasonable feedback about performance given in a reasonable way",
        ],
        answer: 3,
      },
      {
        q: "What does the positive duty in the Sex Discrimination Act require employers to do?",
        options: [
          "Only respond once a complaint has been made",
          "Take reasonable and proportionate measures to eliminate sexual harassment and related conduct as far as possible",
          "Pay compensation to all workers each year",
          "Nothing, it only applies to government agencies",
        ],
        answer: 1,
      },
      {
        q: "Since when has the positive duty been part of the Sex Discrimination Act?",
        options: ["December 2022", "January 2000", "July 2015", "It has not been introduced"],
        answer: 0,
      },
      {
        q: "A colleague says a sexual joke was 'just a joke'. Can it still be sexual harassment?",
        options: [
          "No, if it was meant as a joke it cannot be harassment",
          "No, jokes are always allowed at work",
          "Yes, what matters is that it was unwelcome and its effect on the other person",
          "Only if it was said more than five times",
        ],
        answer: 2,
      },
      {
        q: "Your supervisor is the person harassing you. What should you do?",
        options: [
          "Report it to another person named in the company's policy",
          "Say nothing because you can only report to your supervisor",
          "Post about it on social media",
          "Quit without telling anyone",
        ],
        answer: 0,
      },
      {
        q: "After making a complaint, a colleague is left off the roster as payback. What is this called?",
        options: ["Reasonable management action", "Performance management", "A roster change", "Victimisation"],
        answer: 3,
      },
    ],
  },

  // 10. COUNTER_TERRORISM
  {
    key: "COUNTER_TERRORISM",
    version: 1,
    title: "Crowded places security awareness",
    category: "Skills",
    description:
      "Spotting suspicious behaviour and items, responding to an attack with Escape. Hide. Tell., and reporting to 000 or the National Security Hotline.",
    content: `Crowded places such as shopping centres, stadiums, transport hubs, event venues and places of worship can be targets for violent attacks because large numbers of people gather there. Security officers are the eyes and ears of these places. Your awareness and quick reporting can save lives. Follow your site's procedures and the directions of police.

Suspicious behaviour

Focus on behaviour, not on how someone looks, their race or their religion. Behaviour that may be suspicious includes:

- Taking an unusual interest in security measures, cameras, staff routines, entry points or restricted areas.
- Photographing or filming security features, rather than the usual things people photograph.
- Asking unusual questions about security, staffing or crowd numbers.
- Repeatedly visiting or loitering without a clear reason, or testing security by trying to enter restricted areas.
- Wearing clothing that is out of place, such as heavy coats in hot weather, that could hide items.
- Leaving a bag or item and walking away quickly.

One sign on its own may mean nothing. Trust your training and report what you see. It is better to report and be wrong than to say nothing.

Suspicious items

An unattended item is not always suspicious, but treat it as suspicious if it is hidden, looks out of place, has visible wires, batteries or liquids, gives off an odd smell or sound, or if someone deliberately left it. If you find a suspicious item:

- Do not touch, move or open it.
- Move people away and keep them back, following your site's procedure.
- Do not use a radio or mobile phone close to the item.
- Report it to the control room and call 000.
- Note what it looks like, where it is and when you found it.

Escape. Hide. Tell.

This is Australia's national guidance for what to do in an armed attack.

- Escape: if there is a safe route, leave the area quickly. Leave your belongings behind. Help others to escape if you can, but do not let them slow you down. Do not go towards the danger.
- Hide: if you cannot escape safely, hide. Find a place out of sight, lock or barricade yourself in if you can, stay quiet and put your phone on silent.
- Tell: when it is safe, call 000 and tell police what you know, such as the location, the number of attackers, what they look like and what weapons they have.

When police arrive, follow their instructions, keep your hands visible and do not make sudden movements.

Reporting

- Call 000 in an emergency or if a life is at risk.
- Call the National Security Hotline on 1800 123 400 to report information about possible terrorist activity that is not an emergency. You can report anonymously.
- Always tell the control room and record what you saw in the app as soon as it is safe.`,
    mandatory: false,
    renewalMonths: 24,
    passMark: 80,
    questions: [
      {
        q: "What are the three steps of Australia's national guidance for an armed attack?",
        options: [
          "Run. Fight. Report.",
          "Stop. Look. Listen.",
          "Escape. Hide. Tell.",
          "Duck. Cover. Hold.",
        ],
        answer: 2,
      },
      {
        q: "You cannot safely escape during an armed attack. What should you do?",
        options: [
          "Hide out of sight, stay quiet and silence your phone",
          "Go towards the attacker to see what is happening",
          "Film the attacker on your phone",
          "Stand in the open and wave for help",
        ],
        answer: 0,
      },
      {
        q: "What is the National Security Hotline number?",
        options: ["131 444", "1800 333 000", "13 11 14", "1800 123 400"],
        answer: 3,
      },
      {
        q: "You find a bag with visible wires left under a bench. What should you do?",
        options: [
          "Open it to check what is inside",
          "Move it to a safer place",
          "Do not touch it, move people away and report it to the control room and 000",
          "Use your radio right next to it to call for help",
        ],
        answer: 2,
      },
      {
        q: "Which of these is suspicious behaviour you should report?",
        options: [
          "A family taking photos of a shop display",
          "Someone repeatedly filming entry points and security cameras",
          "A person asking where the toilets are",
          "A shopper carrying several shopping bags",
        ],
        answer: 1,
      },
      {
        q: "What should you base your judgement of suspicious activity on?",
        options: [
          "The person's behaviour",
          "The person's race",
          "The person's religion",
          "The person's accent",
        ],
        answer: 0,
      },
      {
        q: "When police arrive at an attack, what should you do?",
        options: [
          "Run towards them quickly",
          "Point at the attacker with an object in your hand",
          "Ask them for an update before following directions",
          "Follow their instructions and keep your hands visible",
        ],
        answer: 3,
      },
    ],
  },

  // 11. RADIO_PROCEDURE
  {
    key: "RADIO_PROCEDURE",
    version: 1,
    title: "Radio and communication procedure",
    category: "Skills",
    description:
      "How to use a two-way radio professionally: the phonetic alphabet, clear short messages, standard words and emergency priority traffic.",
    content: `The radio is one of your most important safety tools. Everyone on the channel shares it, and in an emergency a clear message can save time and lives. Follow your company's and site's radio procedures and call signs.

Before you transmit

- Check your radio is charged, switched on and on the correct channel at the start of every shift.
- Listen first to make sure nobody else is talking.
- Think about what you will say before you press the button.
- Press the button, wait a moment, then speak, so the start of your message is not cut off.

Clear, short messages

Keep messages brief and to the point. Speak clearly, at a normal pace and volume, with the radio a few centimetres from your mouth. A standard call is:

- Call the other station, then identify yourself: "Control, this is Patrol 2, over."
- Wait for them to answer before giving your message.
- Give the message in short sections and pause to let them respond.

Avoid slang, abbreviations that others may not know, and long explanations. If it is complicated or sensitive, ask to move to a phone call.

Standard words

- "Over": I have finished speaking and am waiting for your reply.
- "Out": I have finished the conversation and do not expect a reply.
- "Received" or "Copy": I have heard and understood your message.
- "Say again": please repeat your last message.
- "Stand by": wait, I will come back to you.

Do not say "over and out", as the two words mean different things.

The phonetic alphabet

Use the phonetic alphabet to spell names, registration plates and other important details so letters are not confused:

- A Alpha, B Bravo, C Charlie, D Delta, E Echo, F Foxtrot, G Golf
- H Hotel, I India, J Juliet, K Kilo, L Lima, M Mike, N November
- O Oscar, P Papa, Q Quebec, R Romeo, S Sierra, T Tango, U Uniform
- V Victor, W Whiskey, X X-ray, Y Yankee, Z Zulu

For example, a registration of ABC 123 is "Alpha Bravo Charlie, one two three".

Emergency priority traffic

An emergency message always has priority. If you need urgent help, use the emergency word or call your site uses, such as "Priority, priority, priority" or your duress button, then give your call sign, location and the problem. When you hear emergency traffic:

- Stop transmitting straight away and keep the channel clear.
- Only respond if you are asked to or you are directly involved.
- Wait until the control room announces that normal traffic can resume.

Professional use only

The radio is for work only. Never use it for personal chat, jokes, music or arguments. Assume that anyone could be listening, including clients and the public. Never broadcast sensitive information such as alarm codes, safe combinations or full personal details of members of the public, unless your procedure allows it.

At the end of your shift

Hand over your radio as directed, put it on charge and report any faults.`,
    mandatory: false,
    renewalMonths: null,
    passMark: 80,
    questions: [
      {
        q: "What does 'over' mean on the radio?",
        options: [
          "I have finished the conversation, no reply needed",
          "I have finished speaking and am waiting for your reply",
          "Please repeat your message",
          "This is an emergency",
        ],
        answer: 1,
      },
      {
        q: "What does 'out' mean on the radio?",
        options: [
          "I am going off shift",
          "Please wait",
          "I have finished the conversation and do not expect a reply",
          "I am leaving the building",
        ],
        answer: 2,
      },
      {
        q: "How do you say the letter 'M' in the phonetic alphabet?",
        options: ["Mary", "Mother", "Metro", "Mike"],
        answer: 3,
      },
      {
        q: "How should a registration plate 'KTP' be read over the radio?",
        options: [
          "Kilo Tango Papa",
          "King Tom Peter",
          "Kay Tee Pee",
          "Kilo Thomas Papa",
        ],
        answer: 0,
      },
      {
        q: "You hear emergency priority traffic on the channel. What should you do?",
        options: [
          "Ask the caller what is going on",
          "Keep the channel clear and only respond if asked or directly involved",
          "Carry on with your routine message",
          "Change channels without telling anyone",
        ],
        answer: 1,
      },
      {
        q: "Which of these is an appropriate use of the work radio?",
        options: [
          "Chatting with a colleague about the weekend",
          "Reading out a site's alarm code",
          "Telling jokes during a quiet shift",
          "Reporting your position to the control room",
        ],
        answer: 3,
      },
      {
        q: "What should you do before you start talking on the radio?",
        options: [
          "Listen to make sure nobody else is talking",
          "Shout so everyone hears you",
          "Turn the volume to zero",
          "Hold the button down for a minute",
        ],
        answer: 0,
      },
    ],
  },
];
